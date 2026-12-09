const { app, core, action, imaging, constants } = require('photoshop');
const { localFileSystem, formats } = require('uxp').storage;
const { zipSync, strToU8 } = require('./fflate.js');
const workbench = require('./workbench.js');
const { planSlices, groupComposite } = require('./selection.js');
const status = document.getElementById('status');
let lastFullExport;

function reportExport(percent, message, stage = '正在导出') {
  const value = Math.floor(percent);
  const bar = document.getElementById('export-progress');
  bar.style.display = 'block';
  bar.setAttribute('aria-valuenow', String(value));
  document.getElementById('export-fill').style.width = `${value}%`;
  document.getElementById('progress-stage').textContent = stage;
  document.getElementById('progress-percent').textContent = `${value}%`;
  status.textContent = message;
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

function textInfo(key, item, resolution) {
  const scale = Math.hypot(key.transform?.xy ?? 0, key.transform?.yy ?? 1);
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
        fontSize:
          (size?._value ?? 0) * (size?._unit === 'pixelsUnit' ? 1 : resolution / 72) * scale,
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
  return {
    ...item,
    text,
    textStyles: styles,
    font: style.font ?? '',
    fontSize: style.fontSize ?? 0,
    color: style.color ?? '#000000',
    alignment: key.paragraphStyleRange?.[0]?.paragraphStyle?.align?._value || ''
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
      const original = rect(reference.bounds);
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
      const placed = rect(copy.bounds);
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

async function exportSelection(doc, selected, scope, file, context) {
  const originalSelection = Array.from(doc.activeLayers);
  try {
    return await renderSelection(doc, selected, scope, file, context);
  } finally {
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

async function renderSelection(doc, selected, scope, file, context) {
  const boards = Array.from(doc.artboards);
  const boardIds = new Set(boards.map((b) => b.id));
  const canvas = { id: 'image', name: doc.name, layers: doc.layers, visible: true };
  const owners = new Map();
  const selectedIds = new Set(selected.map((l) => l.id));
  const selections = new Map();
  if (scope === 'full') {
    for (const board of boards) owners.set(board.id, board);
    canvas.layers = Array.from(doc.layers).filter((layer) => !boardIds.has(layer.id));
    if (boards.length) canvas.name = '画板外图层';
    if (canvas.layers.length) owners.set(canvas.id, canvas);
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
    coordinateSpace: 'document-pixels-to-artboard',
    artboards: []
  };
  const files = {};
  const plans = [];
  const full = scope === 'full';
  let cache;
  if (full && localFileSystem?.getDataFolder) {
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
  for (const owner of owners.values()) {
    const wholeBoard = full || selectedIds.has(owner.id);
    const scanProgress = () =>
      reportExport(
        2 + (13 * plans.length) / owners.size,
        `扫描画板 ${plans.length + 1}/${owners.size}「${owner.name}」· 已识别 ${scanned} 个图层`
      );
    if (full) scanProgress();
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
      ...(wholeBoard ? { preview: `previews/${owner.id}.png` } : {}),
      layers: [],
      texts: [],
      slices: []
    };
    let order = 0;
    const dependencies = new Set();
    async function walk(layers, parentId, depth, hidden, insideSelection) {
      const nodes = [];
      for (const layer of layers) {
        if (context.isCancelled) throw Error('导出已取消');
        const d = await descriptor({ _ref: 'layer', _id: layer.id });
        if (full && ++scanned % 20 === 0) scanProgress();
        const children = layer.layers;
        const selectedBranch = insideSelection || selectedIds.has(layer.id);
        if (!selectedBranch) dependencies.add(layer.id);
        const type = children
          ? 'group'
          : d.textKey
            ? 'text'
            : d.smartObject
              ? 'smart-object'
              : d.hasVectorMask ||
                  ['solidColor', 'gradientLayer', 'patternLayer'].includes(d.adjustment?.[0]?._obj)
                ? 'shape'
                : d.adjustment
                  ? 'adjustment'
                  : 'layer';
        const item = {
          layerId: layer.id,
          name: layer.name,
          type,
          parentId,
          depth,
          zOrder: order++,
          ...(Number.isSafeInteger(d.itemIndex) && { stackIndex: d.itemIndex }),
          hidden: hidden || !layer.visible,
          ...geometry(rect(d.bounds), area)
        };
        if (d.layerEffects)
          item.styleDetails = { ...d.layerEffects, disabled: d.layerFXVisible === false };
        if (d.textKey && item.width && item.height)
          board.texts.push(textInfo(d.textKey, item, doc.resolution));
        else board.layers.push(item);
        const descendants =
          children && selectedBranch
            ? await walk(children, layer.id, depth + 1, item.hidden, true)
            : null;
        nodes.push({
          layer,
          item,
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
      tasks.push(...planSlices(nodes, selectedIds, true));
    } else {
      for (const [parentId, group] of selections.get(owner.id)) {
        const stack = await selectedStacks(group.layers, Array.from(group.parent.layers));
        const nodes = await walk(stack, parentId, group.depth, group.hidden, false);
        tasks.push(...planSlices(nodes, selectedIds, false));
      }
    }
    if (!tasks.length && scope !== 'full') continue;
    if (dependencies.size) {
      for (const task of tasks) dependencies.delete(task.item.layerId);
      board.layers = board.layers.filter((item) => !dependencies.has(item.layerId));
      board.texts = board.texts.filter((item) => !dependencies.has(item.layerId));
    }
    plans.push({ owner, area, board, tasks, outsideLayers });
  }
  const count = plans.reduce((total, plan) => total + plan.tasks.length, 0);
  let rendered = 0;
  for (const [index, { owner, area, board, tasks, outsideLayers }] of plans.entries()) {
    const update = (detail, previewDone) =>
      reportExport(
        15 + (70 * (index + Number(previewDone) + rendered)) / (plans.length + count),
        `画板 ${index + 1}/${plans.length}「${board.name}」· 全稿切图 ${rendered}/${count} · ${detail}`
      );
    if (context.isCancelled) throw Error('导出已取消');
    if (full) update('生成预览', false);
    else if (board.preview) status.textContent = `正在导出画板「${owner.name}」…`;
    if (board.preview) {
      const render = () => png(doc, area, board, null, file, [], null, outsideLayers);
      files[board.preview] =
        cache && !outsideLayers
          ? await cache.render(doc, area, board, null, null, render)
          : await render();
    }
    for (const { layer, item, overlays, reveal, cacheDescription } of tasks) {
      if (context.isCancelled) throw Error('导出已取消');
      if (full) update(item.name, true);
      else
        status.textContent = `正在导出 ${board.slices.length + 1} / ${tasks.length} · ${item.name}`;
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
        mode: 'frame',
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
  if (full) {
    reportExport(85, `已导出 ${count}/${count} 张切图，正在打包`);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { bytes: zipSync(files, { level: 0 }), count };
}

async function send(scope) {
  let temp;
  const full = scope === 'full';
  try {
    if (full) reportExport(0, '正在检查上传位置');
    else document.getElementById('export-progress').style.display = 'none';
    const doc = app.activeDocument;
    if (!doc) throw Error('请先打开设计稿。');
    const selected = scope === 'full' ? [] : Array.from(doc.activeLayers);
    if (scope !== 'full' && !selected.length) throw Error('请选中画板、图层或组。');
    const destination = await workbench.target(doc.name);
    const folder = await localFileSystem.getTemporaryFolder();
    const { bytes, count } = await core.executeAsModal(
      async (ctx) => {
        if (app.activeDocument?.id !== doc.id) throw Error('当前设计稿已切换，请重新发送。');
        const key = full && revisionKey(doc);
        if (key && key === lastFullExport?.key) {
          reportExport(2, '文档未修改，正在读取上次导出包');
          try {
            const bytes = new Uint8Array(
              await lastFullExport.file.read({ format: formats.binary })
            );
            if (!ctx.isCancelled && bytes.length === lastFullExport.size)
              return { bytes, count: lastFullExport.count };
          } catch {
            /* A reclaimed temporary file can be rendered again. */
          }
          if (ctx.isCancelled) throw Error('导出已取消');
          lastFullExport = null;
        }
        temp = await folder.createFile(`render-${Date.now()}.png`, { overwrite: true });
        const result = await exportSelection(doc, selected, scope, temp, ctx);
        if (ctx.isCancelled) throw Error('导出已取消');
        if (key) {
          // The modal owns the document until its original layer selection has been restored.
          lastFullExport = null;
          try {
            reportExport(88, '保存本次导出包，供下次复用');
            const file = await folder.createFile('last-full-export.zip', { overwrite: true });
            await file.write(result.bytes.buffer, { format: formats.binary });
            lastFullExport = {
              key: revisionKey(doc),
              file,
              size: result.bytes.length,
              count: result.count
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
    if (full) reportExport(90, `${count} 张切图`, '准备上传');
    else status.textContent = `正在上传 ${count} 张切图…`;
    await workbench.upload(
      destination,
      bytes,
      (fraction, reused, rate) => {
        const action = reused ? `增量上传 · 复用 ${reused} 张` : '正在上传';
        const speed = Number.isFinite(rate)
          ? ` · ${rate >= 1e6 ? (rate / 1e6).toFixed(1) + ' MB/s' : Math.round(rate / 1000) + ' KB/s'}`
          : '';
        const sent = Math.floor(fraction * 100);
        reportExport(
          full ? 90 + 9 * fraction : sent,
          fraction === 1 ? '交付包已发送，等待服务器确认…' : `已发送 ${sent}%${speed}`,
          action
        );
      },
      full
    );
    const message = `已向「${destination.body.name}」发送 ${count} 张切图。解析完成后可在工作台查看草稿。`;
    reportExport(100, message, '发送完成');
  } catch (err) {
    document.getElementById('export-progress').style.display = 'none';
    status.textContent = `发送未完成：${err?.message || String(err)}`;
  } finally {
    if (temp) await temp.delete().catch((error) => console.warn('清理临时 PNG', error));
  }
}
document.getElementById('send').onclick = () => workbench.run(() => send('layers'));
document.getElementById('send-all').onclick = () => workbench.run(() => send('full'));
