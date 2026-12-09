const { app, core, action, imaging } = require('photoshop');
const { localFileSystem, formats } = require('uxp').storage;
const { zipSync, strToU8 } = require('./fflate.js');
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
  if (!id) throw Error('请先保存 PSD / PSB，再导出交付包以关联文档。');
  return id;
}

async function png(doc, board, entry, layer, file) {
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
    if (layer) {
      app.activeDocument = doc;
      const original = rect(layer.bounds);
      const [copy] = await doc.duplicateLayers([layer], temp);
      app.activeDocument = temp;
      copy.visible = true;
      const placed = rect(copy.bounds);
      const dx = original.left - left - placed.left,
        dy = original.top - top - placed.top;
      if (dx || dy) await copy.translate(dx, dy);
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
  const boardIds = new Set(Array.from(doc.artboards, (b) => b.id));
  const canvas = { id: 'image', name: doc.name, layers: doc.layers, visible: true };
  const owners = new Map();
  for (const layer of selected) {
    let owner = layer;
    while (owner && !boardIds.has(owner.id)) owner = owner.parent;
    if (!owner && !boardIds.size) owner = canvas;
    if (!owner) throw Error(`「${layer.name}」位于画板外，请选择画板内的素材。`);
    if (scope === 'layers' && layer.id === owner.id)
      throw Error('选中了画板，请使用「导出所选画板」。');
    owners.set(owner.id, owner);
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
    const tasks = [];
    let order = 0;
    async function walk(layers, parentId, depth, hidden, covered) {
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
        if (d.textKey && item.width && item.height)
          board.texts.push(textInfo(d.textKey, item, doc.resolution));
        else board.layers.push(item);
        const marked = /^-[hs]-/i.test(layer.name);
        const exportIt =
          scope === 'layers'
            ? selectedIds.has(layer.id)
            : !item.hidden && (marked || (!children && type !== 'adjustment'));
        if (
          scope === 'layers' &&
          !covered &&
          exportIt &&
          (type === 'adjustment' || d.group === true)
        )
          throw Error(`「${layer.name}」依赖下方图层，请在图层面板选中包含它和底图的组，再导出。`);
        const include = !covered && exportIt && item.width > 0 && item.height > 0;
        if (include) tasks.push({ layer, item });
        if (children) await walk(children, layer.id, depth + 1, item.hidden, covered || include);
      }
    }
    await walk(owner.layers, null, 0, !owner.visible, false);
    if (scope === 'layers' && !tasks.length)
      throw Error(`画板「${owner.name}」的选区没有可导出的像素范围。`);
    status.textContent = `正在导出画板「${owner.name}」…`;
    files[board.preview] = await png(doc, area, board, null, file);
    for (const { layer, item } of tasks) {
      if (context.isCancelled) throw Error('导出已取消');
      status.textContent = `正在导出「${item.name}」…`;
      const safe = item.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 70) || 'slice';
      const path = `slices/${owner.id}/${safe}_${layer.id}.png`;
      files[path] = await png(doc, area, item, layer, file);
      board.slices.push({
        ...item,
        file: path,
        mode: 'frame',
        center: { x: item.width / 2, y: item.height / 2 }
      });
    }
    manifest.artboards.push(board);
  }
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  return zipSync(files, { level: 0 });
}

async function save(scope, direct = false) {
  const buttons = Array.from(document.querySelectorAll('button'));
  buttons.forEach((b) => (b.disabled = true));
  let temp;
  try {
    const doc = app.activeDocument,
      selected = Array.from(doc?.activeLayers || []);
    if (!selected.length) throw Error('请打开设计稿并选中画板、图层或组。');
    const name = `${doc.name.replace(/\.ps[db]$/i, '')}-${selected[0].name}`.replace(
      /[\\/:*?"<>|]/g,
      '_'
    );
    const destination = document.getElementById('destination');
    let target, endpoint, token;
    if (direct) {
      const match =
        /^(http:\/\/192\.168\.1\.128:3211\/(?:[\w-]+\/)?transfer\/[\da-f-]{36}\/upload)#([\da-f]{64})$/.exec(
          destination.value.trim()
        );
      if (!match)
        throw Error(
          '请在内网工作台的「Photoshop 交付包」中点击「从 Photoshop 直接投递」，然后粘贴投递地址。'
        );
      [, endpoint, token] = match;
    } else {
      target = await localFileSystem.getFileForSaving(`${name}.zip`, { types: ['zip'] });
      if (!target) return;
    }
    const folder = await localFileSystem.getTemporaryFolder();
    temp = await folder.createFile(`render-${Date.now()}.png`, { overwrite: true });
    const bytes = await core.executeAsModal(
      (ctx) => exportSelection(doc, selected, scope, temp, ctx),
      { commandName: '导出 GameUI 交付包' }
    );
    if (direct) {
      status.textContent = '正在上传选中素材…';
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip', 'X-Upload-Ticket': token },
        body: bytes.buffer
      });
      if (!response.ok)
        throw Error((await response.json()).error || `上传失败（${response.status}）`);
      destination.value = '';
      status.textContent = '上传完成，可继续在 PS 中工作。解析进度和草稿可在工作台查看。';
    } else {
      await target.write(bytes.buffer, { format: formats.binary });
      status.textContent = `已导出 ${target.name}，可在工作台导入。`;
    }
  } catch (err) {
    status.textContent = `导出未完成：${err.message}`;
  } finally {
    buttons.forEach((b) => (b.disabled = false));
    if (temp) await temp.delete();
  }
}
document.getElementById('layers').onclick = () => save('layers');
document.getElementById('send').onclick = () => save('layers', true);
document.getElementById('boards').onclick = () => save('selected');
