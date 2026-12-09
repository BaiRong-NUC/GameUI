const { app, core, action, imaging } = require('photoshop');
const { localFileSystem, formats } = require('uxp').storage;
const { zipSync, strToU8 } = require('./fflate.js');
const workbench = require('./workbench.js');
const { planSlices, groupComposite } = require('./selection.js');
const status = document.getElementById('status');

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

async function renderSelection(doc, selected, scope, file, context) {
  const boards = Array.from(doc.artboards);
  const boardIds = new Set(boards.map((b) => b.id));
  const canvas = { id: 'image', name: doc.name, layers: doc.layers, visible: true };
  const owners = new Map();
  if (scope === 'full') {
    for (const board of boards) owners.set(board.id, board);
    canvas.layers = Array.from(doc.layers).filter((layer) => !boardIds.has(layer.id));
    if (boards.length) canvas.name = '画板外图层';
    if (canvas.layers.length) owners.set(canvas.id, canvas);
  } else {
    for (const layer of selected) {
      let owner = layer;
      while (owner && !boardIds.has(owner.id)) owner = owner.parent;
      if (!owner && !boardIds.size) owner = canvas;
      if (!owner) throw Error(`「${layer.name}」位于画板外，请选择画板内的素材。`);
      owners.set(owner.id, owner);
    }
  }
  const selectedIds = new Set(selected.map((l) => l.id));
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
  for (const owner of owners.values()) {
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
      preview: `previews/${owner.id}.png`,
      layers: [],
      texts: [],
      slices: []
    };
    let order = 0;
    async function walk(layers, parentId, depth, hidden) {
      const nodes = [];
      for (const layer of layers) {
        if (context.isCancelled) throw Error('导出已取消');
        const d = await descriptor({ _ref: 'layer', _id: layer.id });
        const children = layer.layers;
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
          hidden: hidden || !layer.visible,
          ...geometry(rect(d.bounds), area)
        };
        if (d.layerEffects)
          item.styleDetails = { ...d.layerEffects, disabled: d.layerFXVisible === false };
        if (d.textKey && item.width && item.height)
          board.texts.push(textInfo(d.textKey, item, doc.resolution));
        else board.layers.push(item);
        const descendants = children
          ? await walk(children, layer.id, depth + 1, item.hidden)
          : null;
        nodes.push({
          layer,
          item,
          ownHidden: !layer.visible,
          clipped: d.group === true,
          children: descendants,
          composite: descendants && groupComposite(layer, d, descendants)
        });
      }
      return nodes;
    }
    const nodes = await walk(owner.layers, null, 0, !owner.visible);
    const tasks = planSlices(nodes, selectedIds, scope === 'full' || selectedIds.has(owner.id));
    if (!tasks.length && scope !== 'full') continue;
    status.textContent = `正在导出画板「${owner.name}」…`;
    files[board.preview] = await png(doc, area, board, null, file, [], null, outsideLayers);
    for (const { layer, item, overlays, reveal } of tasks) {
      if (context.isCancelled) throw Error('导出已取消');
      status.textContent = `正在导出 ${board.slices.length + 1} / ${tasks.length} · ${item.name}`;
      const safe = item.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 70) || 'slice';
      const path = `slices/${owner.id}/${safe}_${item.layerId}.png`;
      try {
        files[path] = await png(doc, area, item, layer, file, overlays, reveal);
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
    }
    if (!manifest.coverBoard && (scope === 'full' || selectedIds.has(owner.id)))
      manifest.coverBoard = board.id;
    manifest.artboards.push(board);
  }
  if (!manifest.artboards.length)
    throw Error('选区没有可单独导出的像素素材，请选中画板、图层或包含底图的组。');
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  const count = manifest.artboards.reduce((total, board) => total + board.slices.length, 0);
  return { bytes: zipSync(files, { level: 0 }), count };
}

async function send(scope) {
  let temp;
  try {
    const doc = app.activeDocument;
    if (!doc) throw Error('请先打开设计稿。');
    const selected = scope === 'full' ? [] : Array.from(doc.activeLayers);
    if (scope !== 'full' && !selected.length) throw Error('请选中画板、图层或组。');
    const destination = await workbench.target(doc.name);
    const folder = await localFileSystem.getTemporaryFolder();
    temp = await folder.createFile(`render-${Date.now()}.png`, { overwrite: true });
    const { bytes, count } = await core.executeAsModal(
      (ctx) => exportSelection(doc, selected, scope, temp, ctx),
      { commandName: scope === 'full' ? '导出全部画板和图层' : '识别选中素材' }
    );
    status.textContent = `正在上传 ${count} 张切图…`;
    await workbench.upload(destination, bytes);
    status.textContent = `已向「${destination.body.name}」发送 ${count} 张切图。解析完成后可在工作台查看草稿。`;
  } catch (err) {
    status.textContent = `发送未完成：${err?.message || String(err)}`;
  } finally {
    if (temp) await temp.delete().catch((error) => console.warn('清理临时 PNG', error));
  }
}
document.getElementById('send').onclick = () => workbench.run(() => send('layers'));
document.getElementById('send-all').onclick = () => workbench.run(() => send('full'));
