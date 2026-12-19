const { app, core, action, imaging, constants } = require('photoshop');
const { localFileSystem, formats } = require('uxp').storage;
const { zipSync, strToU8 } = require('./fflate.js');
const workbench = require('./workbench.js');
const { planSlices, groupComposite } = require('./selection.js');
const canRenderPixels =
  typeof imaging?.getPixels === 'function' && typeof imaging?.putPixels === 'function';
const control = (id) => document.getElementById(id);
let lastFullExport;
let feedbackGeneration = 0;

function renderJobList(parts) {
  const list = control('job-list');
  while (list.firstChild) list.removeChild(list.firstChild);
  const done = parts.filter((part) => part.job?.phase === 'done').length;
  control('job-total').textContent = `${done} / ${parts.length}`;
  for (const part of parts) {
    const row = document.createElement('div');
    row.className = 'job-row';
    const phase = part.job?.phase || 'waiting';
    const marker = document.createElement('span');
    marker.className = 'job-marker ' + phase;
    marker.textContent = phase === 'done' ? '✓' : phase === 'error' ? '!' : '';
    const name = document.createElement('span');
    name.textContent = name.title = part.name;
    row.appendChild(marker);
    row.appendChild(name);
    list.appendChild(row);
  }
}

function closeFeedback() {
  feedbackGeneration++;
  workbench.stopWatchingImport();
  control('panel-scroll').removeAttribute('data-upload-feedback');
  control('upload-feedback').style.display = 'none';
  control('panel-scroll').style.display = 'flex';
  control('board-upload').focus();
}

function showSuccess(parts) {
  control('export-progress').style.display = 'none';
  control('upload-success').style.display = 'flex';
  control('success-count').textContent = `${parts.length} 个画板上传成功`;
  const feedback = control('notification-status');
  feedback.textContent = '';
  const view = control('view-design');
  view.onclick = async () => {
    try {
      await workbench.viewDesign(parts[0]);
    } catch (error) {
      feedback.textContent = error.message;
    }
  };
  const notify = control('notify-members');
  notify.disabled = false;
  notify.setAttribute('aria-disabled', 'false');
  notify.onclick = async () => {
    if (notify.disabled) return;
    notify.disabled = true;
    notify.setAttribute('aria-disabled', 'true');
    try {
      const { recipients } = await workbench.notifyMembers(parts);
      feedback.textContent = recipients
        ? `已通知 ${recipients} 位项目成员`
        : '当前项目没有其他成员';
    } catch (error) {
      notify.disabled = false;
      notify.setAttribute('aria-disabled', 'false');
      feedback.textContent = error.message;
    }
  };
  control('success-done').onclick = closeFeedback;
}

function reportExport(percent, message, stage = '正在导出', state = 'pending') {
  const card = control('export-progress');
  control('panel-scroll').setAttribute('data-upload-feedback', 'visible');
  card.setAttribute('data-state', state);
  control('progress-stage').textContent = stage;
  const track = control('progress-track');
  track.style.display = Number.isFinite(percent) ? 'block' : 'none';
  if (Number.isFinite(percent)) {
    const value = Math.max(0, Math.min(100, Math.floor(percent)));
    track.setAttribute('aria-valuenow', String(value));
    control('export-fill').style.width = `${value}%`;
    control('progress-percent').textContent = `${value}%`;
  } else {
    track.removeAttribute('aria-valuenow');
    control('progress-percent').textContent = '';
  }
  const detail = control('upload-detail');
  detail.textContent = detail.title = message;
  detail.style.display = message ? 'block' : 'none';
}

function reportImport(job) {
  switch (job.phase) {
    case 'queued':
      return reportExport(null, '等待工作台解析', '工作台已接收');
    case 'parsing':
      return reportExport(job.progress, '', '工作台正在解析');
    case 'done':
      return reportExport(
        null,
        job.result?.duplicate ? '内容相同，已沿用已有版本。' : '可在工作台查看草稿。',
        '解析完成',
        'done'
      );
    case 'error':
      return reportExport(null, job.error || '工作台未返回失败原因。', '工作台导入失败', 'error');
    case 'review':
      return reportExport(null, '请在工作台核对更新范围。', '等待核对');
    case 'reconnecting':
      return reportExport(null, '暂时无法查询解析状态，正在重试。', '工作台已接收');
    case 'forbidden':
      return reportExport(null, '请到工作台核对结果。升级工作台后可在插件查看。', '工作台已接收');
    case 'unavailable':
      return reportExport(null, '列表中未找到本次任务，请在工作台核对结果。', '工作台已接收');
  }
}

function revisionKey(doc) {
  try {
    const state = doc.activeHistoryState;
    if (Number.isInteger(state?.id) && state.docId === doc.id)
      return JSON.stringify([doc.id, doc.name, state.id]);
  } catch {
    /* Some documents do not expose an active history state. */
  }
  return null;
}

async function descriptor(target, property) {
  const ref = property ? [{ _property: property }, target] : [target];
  const [result] = await action.batchPlay([{ _obj: 'get', _target: ref }], {});
  if (result._obj === 'error') throw Error(result.message);
  return result;
}

function rect(bounds) {
  const value = (key) => Number(bounds[key]?._value ?? bounds[key]);
  return {
    left: Math.floor(value('left')),
    top: Math.floor(value('top')),
    right: Math.ceil(value('right')),
    bottom: Math.ceil(value('bottom'))
  };
}

function geometry(bounds, area) {
  const clip = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const left = clip(bounds.left, area.left, area.right),
    top = clip(bounds.top, area.top, area.bottom);
  return {
    x: left - area.left,
    y: top - area.top,
    width: clip(bounds.right, area.left, area.right) - left,
    height: clip(bounds.bottom, area.top, area.bottom) - top
  };
}

function readSliceGuide(frame, layer, descriptor) {
  if (!frame || !layer.name.startsWith('-slice-')) return false;
  const bounds = rect(descriptor.boundsNoEffects ?? descriptor.bounds);
  const exact = layer.name === '-slice-';
  const width = bounds.right - bounds.left,
    height = bounds.bottom - bounds.top;
  if (
    !exact &&
    (layer.layers || width <= 0 || height <= 0 || layer.name !== `-slice-${width}x${height}`)
  )
    return false;
  // Siblings arrive front-to-back. Prefer the first canonical guide over a legacy sized guide.
  if (width > 0 && height > 0 && (!frame.bounds || (exact && !frame.exact))) {
    frame.bounds = bounds;
    frame.exact = exact;
  }
  return true;
}

function sliceMark(layer) {
  if (/^-h-./i.test(layer.name)) return 'tight';
  if (/^-s-./i.test(layer.name) && layer.layers) return 'frame';
  return null;
}

function textInfo(key, item, resolution) {
  const scale = Math.hypot(key.transform?.xy ?? 0, key.transform?.yy ?? 1);
  const pixels = (size) =>
    (size?._value ?? 0) * (size?._unit === 'pixelsUnit' ? 1 : resolution / 72) * scale;
  const text = key.textKey || '';
  const styles = (key.textStyleRange || [])
    .filter((run) => run.from < text.length)
    .map((run) => {
      const s = run.textStyle,
        rgb = s.color || {};
      const size = s.size ?? s.impliedFontSize;
      return {
        from: run.from,
        to: Math.min(run.to, text.length + 1),
        font: s.fontPostScriptName || '',
        fontSize: pixels(size),
        ...(Number.isFinite(s.tracking) && { tracking: s.tracking }),
        ...(s.autoLeading === true
          ? { autoLeading: true }
          : Number.isFinite(s.leading?._value) && { leading: pixels(s.leading) }),
        color:
          '#' +
          [rgb.red, rgb.grain ?? rgb.green, rgb.blue]
            .map((n) =>
              Math.max(0, Math.min(255, Math.round(n ?? 0)))
                .toString(16)
                .padStart(2, '0')
            )
            .join('')
      };
    });
  const style = styles[0] || {};
  const vertical = key.verticalAlignment ?? key.VAlign ?? key.textShape?.[0]?.verticalAlignment;
  return {
    ...item,
    text,
    textStyles: styles,
    font: style.font ?? '',
    fontSize: style.fontSize ?? 0,
    color: style.color ?? '#000000',
    alignment: key.paragraphStyleRange?.[0]?.paragraphStyle?.align?._value || '',
    ...(vertical != null && { verticalAlignment: vertical._value ?? vertical })
  };
}

async function documentIdentity(doc) {
  const props = await descriptor({ _ref: 'document', _id: doc.id }, 'XMPMetadataAsUTF8');
  const xml = props.XMPMetadataAsUTF8 || '';
  const id =
    /xmpMM:DocumentID\s*=\s*["']([^"']+)/i.exec(xml)?.[1] ||
    /<xmpMM:DocumentID>([^<]+)/i.exec(xml)?.[1];
  if (!id) throw Error('请先保存一次 PSD / PSB，以便工作台关联这份设计稿。');
  return id;
}

async function selectLayers(layers) {
  const commands = layers.map((part, index) => ({
    _obj: 'select',
    _target: [{ _ref: 'layer', _id: part.id }],
    ...(index && {
      selectionModifier: { _enum: 'selectionModifierType', _value: 'addToSelection' }
    }),
    makeVisible: false
  }));
  const result = await action.batchPlay(commands, {});
  const failure = result.find((entry) => entry._obj === 'error');
  if (failure) throw Error(failure.message);
}

async function copyMergedPreview(doc, board, temp) {
  // 旧版 PS 没有完整的 Imaging API。合并副本保留透明度和画板在原稿中的坐标。
  app.activeDocument = doc;
  const merged = await doc.duplicate('GameUI 预览', true);
  if (!merged || merged.id === doc.id) throw Error('无法创建画板预览副本');
  try {
    if (board.left || board.top || merged.width !== temp.width || merged.height !== temp.height)
      await merged.crop(board);
    // 只把裁出的像素复制到同尺寸的 sRGB 画布，避免把源稿元数据带进预览 PNG。
    await merged.duplicateLayers([merged.layers[0]], temp);
  } finally {
    await merged.closeWithoutSaving();
    app.activeDocument = temp;
  }
}

async function png(doc, board, entry, layer, file, overlays = [], reveal, outsideLayers) {
  const width = entry.width,
    height = entry.height;
  const temp = await app.createDocument({
    width,
    height,
    resolution: doc.resolution,
    profile: 'sRGB IEC61966-2.1',
    mode: 'RGBColorMode',
    fill: 'transparent'
  });
  if (!temp) throw Error('无法创建导出画布');
  try {
    const left = board.left + (layer ? entry.x : 0),
      top = board.top + (layer ? entry.y : 0);
    if (layer || outsideLayers) {
      app.activeDocument = doc;
      const stack = outsideLayers ?? [...overlays.map((node) => node.layer), layer];
      const reference = outsideLayers?.find((part) => part.visible) ?? stack[stack.length - 1];
      // A group's bounds can be reported as the entire document on each canvas.
      const anchor = (part) => rect((part.layers && part.boundsNoEffects) || part.bounds);
      const original = anchor(reference);
      // Photoshop may duplicate the entire active selection when it includes the requested layer.
      await selectLayers(stack);
      const previousIds = new Set(Array.from(temp.layers, (part) => part.id));
      await doc.duplicateLayers(stack, temp);
      app.activeDocument = temp;
      const copies = Array.from(temp.layers).filter((part) => !previousIds.has(part.id));
      if (copies.length !== stack.length) throw Error(`复制「${entry.name}」时图层数量不一致。`);
      const copy = copies[stack.indexOf(reference)];
      if (!outsideLayers) copy.visible = true;
      if (reveal) copies[stack.indexOf(reveal)].visible = true;
      const placed = anchor(copy);
      const dx = original.left - left - placed.left,
        dy = original.top - top - placed.top;
      if (dx || dy) {
        if (copies.length === 1) await copy.translate(dx, dy);
        else {
          // Move the clipping stack together, before Photoshop rasterizes the cropped canvas.
          await selectLayers(copies);
          const results = await action.batchPlay(
            [
              {
                _obj: 'move',
                _target: [{ _ref: 'layer', _enum: 'ordinal', _value: 'targetEnum' }],
                to: {
                  _obj: 'offset',
                  horizontal: { _unit: 'pixelsUnit', _value: dx },
                  vertical: { _unit: 'pixelsUnit', _value: dy }
                }
              }
            ],
            {}
          );
          const failure = results.find((result) => result._obj === 'error');
          if (failure) throw Error(failure.message);
        }
      }
    } else if (!canRenderPixels) {
      await copyMergedPreview(doc, board, temp);
    } else {
      const result = await imaging.getPixels({
        documentID: doc.id,
        sourceBounds: board,
        colorSpace: 'RGB',
        colorProfile: 'sRGB IEC61966-2.1',
        componentSize: 8,
        applyAlpha: false
      });
      try {
        await imaging.putPixels({
          documentID: temp.id,
          layerID: temp.activeLayers[0].id,
          imageData: result.imageData,
          targetBounds: {
            left: result.sourceBounds.left - left,
            top: result.sourceBounds.top - top
          }
        });
      } finally {
        await result.imageData.dispose();
      }
    }
    await temp.saveAs.png(file, {}, true);
    return new Uint8Array(await file.read({ format: formats.binary }));
  } finally {
    await temp.closeWithoutSaving();
    app.activeDocument = doc;
  }
}

async function exportSelection(doc, selected, scope, file, context, options) {
  const originalSelection = Array.from(doc.activeLayers);
  let history;
  async function hideGuides(guides) {
    if (!guides.length) return;
    history = await context.hostControl.suspendHistory({
      documentID: doc.id,
      name: '临时隐藏切图边框'
    });
    for (const guide of guides) guide.visible = false;
  }
  try {
    return await renderSelection(doc, selected, scope, file, context, options, hideGuides);
  } finally {
    if (history !== undefined) await context.hostControl.resumeHistory(history, false);
    app.activeDocument = doc;
    if (!context.isCancelled) {
      if (originalSelection.length) await selectLayers(originalSelection);
      else if (doc.activeLayers.length)
        await action.batchPlay(
          [
            {
              _obj: 'selectNoLayers',
              _target: [{ _ref: 'layer', _enum: 'ordinal', _value: 'targetEnum' }]
            }
          ],
          {}
        );
    }
  }
}

// A clipped layer needs its base and the visible overlays in the same clipping stack.
async function selectedStacks(layers, siblings) {
  const positions = new Map(siblings.map((part, index) => [part.id, index]));
  const included = new Set();
  const flags = new Map();
  async function clipped(index) {
    if (!flags.has(index)) {
      const d = await descriptor({ _ref: 'layer', _id: siblings[index].id }, 'group');
      flags.set(index, d.group === true);
    }
    return flags.get(index);
  }
  for (const layer of layers) {
    const index = positions.get(layer.id);
    if (index === undefined) throw Error('找不到选中图层，请重新选择。');
    if (included.has(index)) continue;
    let first = index,
      last = index;
    while (first > 0 && (await clipped(first - 1))) first--;
    while (last + 1 < siblings.length && (await clipped(last))) last++;
    for (let i = first; i <= last; i++) included.add(i);
  }
  return siblings.filter((_, index) => included.has(index));
}

async function renderSelection(doc, selected, scope, file, context, options = {}, hideGuides) {
  const boards = Array.from(doc.artboards);
  const boardIds = new Set(boards.map((b) => b.id));
  const canvas = { id: 'image', name: doc.name, layers: doc.layers, visible: true };
  const owners = new Map();
  const guides = new Map();
  if (scope === 'layers') {
    const targets = new Map();
    for (const layer of selected) {
      let target = layer;
      for (
        let part = layer;
        part && part !== doc && part.typename !== 'Document' && !boardIds.has(part.id);
        part = part.parent
      ) {
        if (sliceMark(part)) {
          target = part;
          break;
        }
      }
      targets.set(target.id, target);
    }
    selected = Array.from(targets.values());
  }
  const selectedIds = new Set(selected.map((l) => l.id));
  const selections = new Map();
  if (scope === 'full') {
    for (const board of boards) owners.set(board.id, board);
    canvas.layers = Array.from(doc.layers).filter((layer) => !boardIds.has(layer.id));
    if (boards.length) canvas.name = '画板外图层';
    if (canvas.layers.length && (!boards.length || !options.markedOnly))
      owners.set(canvas.id, canvas);
  } else {
    for (const layer of selected) {
      const ancestors = [];
      let ancestor = layer;
      while (
        ancestor &&
        ancestor !== doc &&
        ancestor.typename !== 'Document' &&
        !boardIds.has(ancestor.id)
      ) {
        if (ancestor !== layer) ancestors.push(ancestor);
        ancestor = ancestor.parent;
      }
      const owner =
        ancestor &&
        ancestor !== doc &&
        ancestor.typename !== 'Document' &&
        boardIds.has(ancestor.id)
          ? ancestor
          : boards.length
            ? null
            : canvas;
      if (!owner) throw Error(`「${layer.name}」位于画板外，请选择画板内的素材。`);
      owners.set(owner.id, owner);
      if (selectedIds.has(owner.id) || ancestors.some((parent) => selectedIds.has(parent.id)))
        continue;
      if (!selections.has(owner.id)) selections.set(owner.id, new Map());
      const groups = selections.get(owner.id);
      const parent = ancestors[0] ?? owner;
      const parentId = ancestors.length ? parent.id : null;
      if (!groups.has(parentId))
        groups.set(parentId, {
          parent,
          depth: ancestors.length,
          hidden: !owner.visible || ancestors.some((part) => !part.visible),
          layers: []
        });
      groups.get(parentId).layers.push(layer);
    }
  }
  const manifest = {
    kind: 'gameui-photoshop-delivery',
    schemaVersion: 2,
    document: doc.name,
    documentId: await documentIdentity(doc),
    scope,
    ...(options.designScale && { designScale: options.designScale }),
    coordinateSpace: 'document-pixels-to-artboard',
    artboards: []
  };
  const files = {};
  const plans = [];
  const full = scope === 'full';
  let cache;
  if (full && canRenderPixels && localFileSystem?.getDataFolder) {
    try {
      cache = await require('./render-cache.js').renderCache(manifest.documentId);
    } catch {
      /* A missing or unavailable plugin data folder does not block export. */
    }
  }
  let cacheLeaves = false;
  if (cache) {
    try {
      cacheLeaves =
        doc.bitsPerChannel === constants.BitsPerChannelType.EIGHT &&
        doc.mode === constants.DocumentMode.RGB &&
        doc.colorProfileName === 'sRGB IEC61966-2.1';
    } catch {
      /* Some Photoshop documents have no assigned color profile. */
    }
  }
  let scanned = 0;
  let documentAngle;
  function globalAngle() {
    // Older hosts can omit this optional document property.
    if (!documentAngle)
      documentAngle = descriptor({ _ref: 'document', _id: doc.id }, 'globalAngle')
        .then(({ globalAngle }) => globalAngle?._value ?? globalAngle)
        .catch(() => undefined);
    return documentAngle;
  }
  for (const owner of owners.values()) {
    const wholeBoard = full || selectedIds.has(owner.id);
    const scanProgress = () =>
      reportExport(
        2 + (13 * plans.length) / owners.size,
        `扫描画板 ${plans.length + 1}/${owners.size}「${owner.name}」· 已识别 ${scanned} 个图层`
      );
    scanProgress();
    const area =
      owner === canvas
        ? { left: 0, top: 0, right: doc.width, bottom: doc.height }
        : rect(
            (await descriptor({ _ref: 'layer', _id: owner.id }, 'artboard')).artboard.artboardRect
          );
    const outsideLayers = owner === canvas && boards.length ? canvas.layers : null;
    if (outsideLayers) {
      const bounds = outsideLayers
        .map((part) => rect(part.bounds))
        .filter((r) => r.right > r.left && r.bottom > r.top);
      if (bounds.length)
        Object.assign(area, {
          left: Math.min(...bounds.map((r) => r.left)),
          top: Math.min(...bounds.map((r) => r.top)),
          right: Math.max(...bounds.map((r) => r.right)),
          bottom: Math.max(...bounds.map((r) => r.bottom))
        });
    }
    const board = {
      id: String(owner.id),
      name: owner.name,
      x: area.left,
      y: area.top,
      width: area.right - area.left,
      height: area.bottom - area.top,
      ...(wholeBoard ? { preview: `previews/${owner.id}.png`, inspectMarkedOnly: true } : {}),
      layers: [],
      texts: [],
      slices: []
    };
    let order = 0;
    const dependencies = new Set();
    async function walk(layers, parentId, depth, hidden, insideSelection, frameOwner) {
      const nodes = [];
      for (const layer of layers) {
        if (context.isCancelled) throw Error('导出已取消');
        const d = await descriptor({ _ref: 'layer', _id: layer.id });
        if (++scanned % 20 === 0) scanProgress();
        if (readSliceGuide(frameOwner, layer, d)) {
          if (!board.sliceGuides) board.sliceGuides = [];
          board.sliceGuides.push(layer.id);
          if (layer.visible) guides.set(layer.id, layer);
          continue;
        }
        const children = layer.layers;
        const mark = sliceMark(layer);
        const selectedBranch = insideSelection || selectedIds.has(layer.id);
        if (!selectedBranch) dependencies.add(layer.id);
        const type = children
          ? 'group'
          : d.textKey
            ? 'text'
            : d.smartObject
              ? 'smart-object'
              : d.hasVectorMask ||
                  ['solidColor', 'solidColorLayer', 'gradientLayer', 'patternLayer'].includes(
                    d.adjustment?.[0]?._obj
                  )
                ? 'shape'
                : d.adjustment
                  ? 'adjustment'
                  : 'layer';
        const item = {
          layerId: layer.id,
          name: mark ? layer.name.slice(3) : layer.name,
          type,
          parentId,
          depth,
          zOrder: order++,
          ...(Number.isFinite(d.opacity) && { opacity: d.opacity / 255 }),
          ...(Number.isSafeInteger(d.itemIndex) && { stackIndex: d.itemIndex }),
          hidden: hidden || !layer.visible,
          ...geometry(rect((children && mark && d.boundsNoEffects) || d.bounds), area)
        };
        if (d.layerEffects) {
          item.styleDetails = { ...d.layerEffects, disabled: d.layerFXVisible === false };
          if (
            Object.values(d.layerEffects)
              .flat()
              .some((fx) => fx?.useGlobalAngle)
          ) {
            const angle = d.globalAngle?._value ?? d.globalAngle ?? (await globalAngle());
            if (Number.isFinite(angle)) item.globalAngle = angle;
          }
        }
        if ((type === 'shape' || type === 'text') && Number.isFinite(d.fillOpacity))
          item.fillOpacity = d.fillOpacity / 255;
        if (type === 'shape') {
          const fill = d.adjustment?.[0];
          if (['solidColorLayer', 'solidColor', 'gradientLayer'].includes(fill?._obj))
            item.vectorFill = fill;
          if (d.AGMStrokeStyleInfo || d.strokeStyle)
            item.vectorStroke = d.AGMStrokeStyleInfo ?? d.strokeStyle;
          const origins =
            d.keyOriginType?.keyDescriptorList ??
            d.keyOriginType ??
            d.vectorOrigination?.keyDescriptorList;
          if (Array.isArray(origins) && origins.length === 1 && !origins[0].keyShapeInvalidated)
            item.shapeRadii = origins[0].keyOriginRRectRadii;
        }
        if (d.textKey && item.width && item.height)
          board.texts.push(textInfo(d.textKey, item, doc.resolution));
        else board.layers.push(item);
        const frame = mark === 'frame' ? {} : null;
        const descendants =
          children && selectedBranch
            ? await walk(children, layer.id, depth + 1, item.hidden, true, frame)
            : null;
        if (frame?.bounds) Object.assign(item, geometry(frame.bounds, area));
        nodes.push({
          layer,
          item,
          mark,
          ownHidden: !layer.visible,
          clipped: d.group === true,
          // getPixels can fingerprint a plain visible leaf. Masks, effects, clipping stacks
          // and high bit depths must use the original Photoshop renderer on every export.
          cacheDescription:
            cacheLeaves &&
            !children &&
            !item.hidden &&
            !d.layerEffects &&
            !d.hasUserMask &&
            !d.hasVectorMask &&
            !d.hasFilterMask &&
            !d.adjustment &&
            !d.group &&
            d.mode?._value === 'normal' &&
            d.opacity === 255 &&
            (d.fillOpacity ?? 255) === 255 &&
            !d.smartObjectMore?.filterFX &&
            !d.filterFX
              ? d
              : null,
          children: descendants,
          composite: descendants && groupComposite(layer, d, descendants)
        });
      }
      return nodes;
    }
    const tasks = [];
    if (wholeBoard) {
      const nodes = await walk(owner.layers, null, 0, !owner.visible, true);
      tasks.push(...planSlices(nodes, selectedIds, true, options.markedOnly));
    } else {
      for (const [parentId, group] of selections.get(owner.id)) {
        const stack = await selectedStacks(group.layers, Array.from(group.parent.layers));
        const nodes = await walk(stack, parentId, group.depth, group.hidden, false);
        tasks.push(...planSlices(nodes, selectedIds, false, options.markedOnly));
      }
    }
    if (!tasks.length && !wholeBoard) continue;
    if (dependencies.size) {
      for (const task of tasks) dependencies.delete(task.item.layerId);
      board.layers = board.layers.filter((item) => !dependencies.has(item.layerId));
      board.texts = board.texts.filter((item) => !dependencies.has(item.layerId));
    }
    plans.push({ owner, area, board, tasks, outsideLayers });
  }
  const count = plans.reduce((total, plan) => total + plan.tasks.length, 0);
  if (guides.size) await hideGuides(Array.from(guides.values()));
  let rendered = 0;
  for (const [index, { owner, area, board, tasks, outsideLayers }] of plans.entries()) {
    const update = (detail, previewDone) =>
      reportExport(
        15 + (70 * (index + Number(previewDone) + rendered)) / (plans.length + count),
        `画板 ${index + 1}/${plans.length}${count ? ` · 切图 ${rendered}/${count}` : ''} · ${detail} · ${board.name}`
      );
    if (context.isCancelled) throw Error('导出已取消');
    if (board.preview) {
      update('生成预览', false);
      const render = () => png(doc, area, board, null, file, [], null, outsideLayers);
      files[board.preview] =
        cache && !outsideLayers
          ? await cache.render(doc, area, board, null, null, render)
          : await render();
    }
    for (const { layer, item, overlays, reveal, cacheDescription, mark } of tasks) {
      if (context.isCancelled) throw Error('导出已取消');
      update(item.name, true);
      const safe = item.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 70) || 'slice';
      const path = `slices/${owner.id}/${safe}_${item.layerId}.png`;
      try {
        const render = () => png(doc, area, item, layer, file, overlays, reveal);
        files[path] =
          cacheDescription && !overlays?.length && !reveal
            ? await cache.render(doc, area, item, layer, cacheDescription, render)
            : await render();
      } catch (error) {
        throw Error(
          `画板「${board.name}」的「${item.name}」渲染失败：${error?.message || String(error)}`
        );
      }
      board.slices.push({
        ...item,
        file: path,
        mode: mark ?? 'frame',
        ...(mark && { marked: true }),
        center: { x: item.width / 2, y: item.height / 2 }
      });
      rendered++;
    }
    if (!manifest.coverBoard && (scope === 'full' || selectedIds.has(owner.id)))
      manifest.coverBoard = board.id;
    manifest.artboards.push(board);
  }
  if (!manifest.artboards.length)
    throw Error('选区没有可单独导出的像素素材，请选中画板、图层或包含底图的组。');
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  if (cache) await cache.finish();
  reportExport(85, '正在打包画板与素材');
  if (full) await new Promise((resolve) => setTimeout(resolve, 0));
  return { bytes: zipSync(files, { level: 0 }), count, boardCount: manifest.artboards.length };
}

function owningBoard(doc, layer, boards) {
  for (
    let parent = layer;
    parent && parent !== doc && parent.typename !== 'Document';
    parent = parent.parent
  ) {
    if (boards.has(parent.id)) return boards.get(parent.id);
  }
}

async function transfer(doc, part, scope, totals) {
  const { selected, options, destination } = part;
  let temp;
  const full = scope === 'full';
  try {
    const folder = await localFileSystem.getTemporaryFolder();
    const { bytes, count, boardCount } = await core.executeAsModal(
      async (ctx) => {
        if (app.activeDocument?.id !== doc.id) throw Error('当前设计稿已切换，请重新发送。');
        if (full && options.boardIds?.length === 0 && doc.artboards.length)
          throw Error('当前文档已包含画板，请重新选择上传范围。');
        const targets =
          !full && options.boardIds
            ? require('./upload-options.js').resolveUploadBoards(doc, options)
            : selected;
        if (part.boardId !== undefined) {
          const boards = new Map(Array.from(doc.artboards, (board) => [board.id, board]));
          if (
            boards.get(part.boardId)?.name !== part.name ||
            targets.some((layer) => owningBoard(doc, layer, boards)?.id !== part.boardId)
          )
            throw Error(`「${part.name}」画板已改名或所选素材已移动，请重新选择后上传。`);
        }
        const revision = full && revisionKey(doc);
        const exportKey = (state) =>
          state && JSON.stringify([state, !!options.markedOnly, options.designScale]);
        const key = exportKey(revision);
        if (key && key === lastFullExport?.key) {
          reportExport(2, '文档未修改，正在读取上次导出包');
          try {
            const bytes = new Uint8Array(
              await lastFullExport.file.read({ format: formats.binary })
            );
            if (!ctx.isCancelled && bytes.length === lastFullExport.size)
              return { bytes, count: lastFullExport.count, boardCount: lastFullExport.boardCount };
          } catch {
            /* A reclaimed temporary file can be rendered again. */
          }
          if (ctx.isCancelled) throw Error('导出已取消');
          lastFullExport = null;
        }
        temp = await folder.createFile(`render-${Date.now()}.png`, { overwrite: true });
        const result = await exportSelection(doc, targets, scope, temp, ctx, options);
        if (ctx.isCancelled) throw Error('导出已取消');
        if (key) {
          // The modal owns the document until its original layer selection has been restored.
          lastFullExport = null;
          try {
            reportExport(88, '保存本次导出包，供下次复用');
            const file = await folder.createFile('last-full-export.zip', { overwrite: true });
            await file.write(result.bytes.buffer, { format: formats.binary });
            lastFullExport = {
              key: exportKey(revisionKey(doc)),
              file,
              size: result.bytes.length,
              count: result.count,
              boardCount: result.boardCount
            };
          } catch (error) {
            console.warn('暂时无法缓存导出包', error);
          }
        }
        if (ctx.isCancelled) throw Error('导出已取消');
        return result;
      },
      { commandName: scope === 'full' ? '导出全部画板和图层' : '识别选中素材', interactive: true }
    );
    totals.boards += boardCount;
    totals.slices += count;
    control('upload-counts').textContent = `${totals.boards} 个画板 · ${totals.slices} 张切图`;
    reportExport(0, count ? '' : '本次包含画板预览和图层信息。', '正在上传');
    const jobId = await workbench.upload(
      destination,
      bytes,
      (fraction, reused, rate) => {
        const action = reused ? `增量上传 · 复用 ${reused} 张` : '正在上传';
        const speed = Number.isFinite(rate)
          ? `传输速度 ${rate >= 1e6 ? (rate / 1e6).toFixed(1) + ' MB/s' : Math.round(rate / 1000) + ' KB/s'}`
          : '';
        if (fraction === 1) reportExport(null, '', '等待接收确认');
        else reportExport(fraction * 100, speed, action);
      },
      full
    );
    return jobId;
  } finally {
    if (temp) await temp.delete().catch((error) => console.warn('清理临时 PNG', error));
  }
}

function uploadParts(doc, scope, options) {
  const boards = Array.from(doc.artboards);
  if (scope === 'full') {
    // The explicit full-document command also includes artwork outside the artboards.
    return [{ name: doc.name, selected: [], options }];
  }
  const selected = options.boardIds
    ? require('./upload-options.js').resolveUploadBoards(doc, options)
    : Array.from(doc.activeLayers);
  if (!selected.length) throw Error('请选中画板、图层或组。');
  if (!boards.length) return [{ name: doc.name, selected, options }];
  const byId = new Map(boards.map((board) => [board.id, board]));
  const groups = new Map();
  for (const layer of selected) {
    const board = owningBoard(doc, layer, byId);
    if (!board) throw Error(`「${layer.name}」位于画板外，请选择画板内的素材。`);
    if (!groups.has(board)) groups.set(board, []);
    groups.get(board).push(layer);
  }
  return Array.from(groups, ([board, layers]) => {
    return {
      boardId: board.id,
      name: board.name,
      selected: layers,
      options: options.boardIds ? { ...options, boardIds: [board.id] } : options
    };
  });
}

// UXP supports native dialog elements. Use ordinary DOM text for all PSD and project labels.
async function chooseTarget(part, match) {
  if (match.exact && match.choices.length === 1) return match.choices[0];
  if (!match.choices.length) return null;
  const dialog = document.createElement('dialog');
  const title = document.createElement('h3');
  title.textContent = `关联「${part.name}」${part.boardId === undefined ? '' : ` · PS 图层 #${part.boardId}`}`;
  dialog.appendChild(title);
  let picked;
  function option(label, value) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => {
      picked = value;
      dialog.close();
    };
    dialog.appendChild(button);
  }
  for (const b of match.choices)
    option(`${b.fileName} · 文件 #${b.doc} · ${b.name} (#${b.boardKey}) · V${b.number}`, b);
  if (!match.exact) option('作为新画板上传', null);
  option('取消上传', undefined);
  document.body.appendChild(dialog);
  try {
    await dialog.uxpShowModal({
      title: '选择历史画板',
      resize: 'both',
      size: { width: 380, height: 340 }
    });
  } finally {
    dialog.remove();
  }
  if (picked === undefined) throw Error('已取消上传');
  return picked;
}

function reportBoardImports(parts) {
  renderJobList(parts);
  if (parts.every((p) => p.job?.phase === 'done')) showSuccess(parts);
  control('progress-back').style.display = 'flex';
  if (parts.length === 1) return reportImport(parts[0].job);
  const done = parts.filter((part) => part.job?.phase === 'done').length;
  const summary = `${done}/${parts.length} 个画板解析完成`;
  if (done === parts.length) return reportExport(null, summary, '解析完成', 'done');
  const failed = parts.find((part) => part.job?.phase === 'error');
  if (failed) return reportExport(null, `「${failed.name}」${failed.job.error}`, summary, 'error');
  const unknown = parts.some((part) =>
    ['unavailable', 'forbidden', 'review'].includes(part.job?.phase)
  );
  const parsing = parts.some((part) => part.job?.phase === 'parsing');
  const percent =
    parsing && !unknown
      ? parts.reduce(
          (sum, part) => sum + (part.job?.phase === 'done' ? 100 : part.job?.progress || 0),
          0
        ) / parts.length
      : null;
  return reportExport(
    percent,
    unknown ? `${summary}，请到工作台核对结果。` : summary,
    parsing ? '工作台正在解析' : '工作台已接收'
  );
}

async function send(scope, options = {}) {
  const generation = ++feedbackGeneration;
  workbench.stopWatchingImport();
  control('panel-scroll').style.display = 'none';
  control('upload-feedback').style.display = 'flex';
  control('export-progress').style.display = 'flex';
  control('upload-success').style.display = 'none';
  control('progress-back').style.display = 'none';
  control('progress-back').onclick = closeFeedback;
  renderJobList([]);
  const label = control('upload-name');
  label.textContent = label.title = '';
  control('upload-counts').textContent = '';
  control('status').textContent = '';
  control('inventory-status').textContent = '';
  let accepted = 0,
    complete = false,
    parts = [],
    currentPart;
  try {
    reportExport(0, '正在检查上传位置');
    const doc = app.activeDocument;
    if (!doc) throw Error('请先打开设计稿。');
    if (options.documentId !== undefined && doc.id !== options.documentId)
      throw Error('当前设计稿已切换，请重新选择画板。');
    parts = uploadParts(doc, scope, options);
    renderJobList(parts);
    const matchSource =
      parts.every((part) => part.boardId !== undefined) ||
      (options.boardIds?.length === 0 && !doc.artboards.length);
    if (matchSource) for (const part of parts) part.layerKey = String(part.boardId ?? 'image');
    const sourceId = matchSource ? await documentIdentity(doc) : null;
    const lookup = matchSource && (await workbench.boardTargets(sourceId, parts));
    const layerKeys =
      options.completeInventory === true && lookup && options.boardIds.map(String).sort();
    async function checkInventory() {
      if (
        generation !== feedbackGeneration ||
        app.activeDocument?.id !== doc.id ||
        JSON.stringify(Array.from(doc.artboards, (b) => String(b.id)).sort()) !==
          JSON.stringify(layerKeys) ||
        (await documentIdentity(doc)) !== sourceId
      )
        throw Error('PSD 或画板清单已变化，请重新上传该页全部画板。');
    }
    async function reviewRemovals() {
      await checkInventory();
      const inventory = { completeInventory: true, sourceId, layerKeys };
      const review = await workbench.boardRemovals(lookup.location, inventory);
      if (!review.boards.length) return '';
      await checkInventory();
      const ids = await require('./board-removals.js').chooseRemovals(doc.name, review.boards);
      if (!ids.length) return '已保留网站上的画板';
      await checkInventory();
      const result = await workbench.boardRemovals(lookup.location, inventory, {
        ids,
        token: review.token
      });
      return `已从网站移除 ${result.updated} 张画板`;
    }
    // If the last artboard was removed, reconcile it without creating a placeholder board.
    if (layerKeys && !layerKeys.length) {
      const message = await reviewRemovals();
      if (message) {
        renderJobList([]);
        control('progress-back').style.display = 'flex';
        reportExport(null, message, '已核对画板', 'done');
        return;
      }
    } else if (layerKeys) await checkInventory();
    let reviewed = false;
    for (const part of parts) {
      currentPart = part;
      if (app.activeDocument?.id !== doc.id) throw Error('当前设计稿已切换，请重新发送。');
      if (lookup) {
        const layerKey = part.layerKey;
        const choice = await chooseTarget(
          part,
          lookup.matches.find((m) => m.layerKey === layerKey)
        );
        part.identity = {
          sourceId,
          layerKey,
          location: lookup.location,
          doc: choice?.doc,
          targetBoard: choice?.asset
        };
      }
      part.destination = await workbench.target(
        part.name,
        !lookup && part === parts[0],
        part.identity
      );
    }
    const totals = { boards: 0, slices: 0 };
    const ongoing = new Map();
    for (const part of parts) {
      currentPart = part;
      const targetDoc = part.identity?.doc;
      if (ongoing.has(targetDoc)) {
        const prior = await ongoing.get(targetDoc);
        if (prior.phase !== 'done') throw Error('同一文件的上一张画板未完成上传，请核对后重试。');
        part.destination = await workbench.target(part.name, true, part.identity);
      }
      label.textContent = label.title = part.destination.body.name;
      const id = await transfer(doc, part, scope, totals);
      part.jobId = id;
      accepted++;
      part.job = { phase: 'queued' };
      complete = accepted === parts.length;
      if (complete) {
        if (parts.length > 1) label.textContent = label.title = parts.map((p) => p.name).join('、');
        reportBoardImports(parts);
      }
      let settled;
      if (targetDoc)
        ongoing.set(
          targetDoc,
          new Promise((resolve) => {
            settled = resolve;
          })
        );
      workbench.watchImport(
        id,
        (job) => {
          part.job = job;
          if (['done', 'error', 'unavailable', 'forbidden', 'review'].includes(job.phase))
            settled?.(job);
          if (complete) {
            reportBoardImports(parts);
            if (layerKeys?.length && !reviewed && parts.every((p) => p.job?.phase === 'done')) {
              reviewed = true;
              void reviewRemovals()
                .catch((e) => `移除核对未完成。${e.message}`)
                .then((message) => {
                  if (generation === feedbackGeneration)
                    control('inventory-status').textContent = message;
                });
            }
          } else renderJobList(parts);
        },
        () => settled?.({ phase: 'stopped' })
      );
    }
  } catch (error) {
    control('progress-back').style.display = 'flex';
    const reason = error?.message || String(error);
    if (currentPart && !currentPart.jobId) {
      currentPart.job = { phase: 'error', error: reason };
      renderJobList(parts);
    }
    reportExport(
      null,
      accepted ? `工作台已接收 ${accepted} 个画板。${reason}` : reason,
      '上传未完成',
      'error'
    );
  }
}
if (typeof module !== 'undefined') module.exports = { send };
