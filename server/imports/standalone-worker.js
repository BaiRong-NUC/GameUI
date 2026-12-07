import { parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { readPsd, getCompositeImageData, initializeCanvas } from 'ag-psd';
import { psdSlices } from './psd-slices.js';
import { displayPng, profileChunk } from './psd-color.js';

initializeCanvas(
  () => {
    throw Error('无法解码合成预览');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
);

function boardLayers(nodes, board) {
  const layers = [];
  let syntheticId = -1;
  function walk(nodes, parent, depth = 0) {
    let base;
    for (const l of nodes) {
      if (layers.length >= 10000) throw Error('单个画板的图层超过 10000 个，请拆分设计稿');
      const x = Math.max(0, (l.left ?? board.x) - board.x),
        y = Math.max(0, (l.top ?? board.y) - board.y);
      const width = Math.max(0, Math.min(board.width, (l.right ?? board.x) - board.x) - x);
      const height = Math.max(0, Math.min(board.height, (l.bottom ?? board.y) - board.y) - y);
      const item = {
        type: l.children
          ? 'group'
          : l.adjustment
            ? 'adjustment'
            : l.placedLayer
              ? 'smart-object'
              : l.vectorFill || l.vectorStroke
                ? 'shape'
                : 'layer',
        layerId: l.id ?? syntheticId--,
        name: l.name || '未命名',
        x,
        y,
        width,
        height
      };
      if (parent) Object.assign(item, { parentId: parent.layerId, depth });
      if (l.sliceKey) item.sliceKey = l.sliceKey;
      if (l.coveredBySlice || parent?.coveredBySlice) item.coveredBySlice = true;
      if (l.hidden || parent?.hidden || board.hidden) item.hidden = true;
      if (l.blendMode && !['normal', 'pass through'].includes(l.blendMode))
        item.blendMode = l.blendMode;
      if (l.clipping) {
        item.clipping = true;
        item.clipBaseId = base?.layerId;
      } else base = item;
      if (l.mask || l.realMask)
        item.pixelMask = (l.realMask ?? l.mask).disabled ? '已停用' : '已启用';
      if (l.vectorMask) item.vectorMask = l.vectorMask.disable ? '已停用' : '已启用';
      if (l.effects) {
        item.styleDetails = l.effects;
        item.effects = Object.keys(l.effects)
          .filter((k) => !['disabled', 'scale'].includes(k))
          .join('、');
      }
      if (l.adjustment) item.adjustment = l.adjustment.type;
      if (l.sliceWarning) item.sliceWarning = l.sliceWarning;
      if (l.text) {
        const style = l.text.style || {},
          color = style.fillColor;
        Object.assign(item, {
          type: 'text',
          text: l.text.text || '',
          font: style.font?.name,
          fontSize: style.fontSize,
          color:
            color && 'r' in color
              ? '#' +
                [color.r, color.g, color.b]
                  .map((v) => Math.round(v).toString(16).padStart(2, '0'))
                  .join('')
              : undefined
        });
      }
      layers.push(item);
      if (l.children) walk(l.children, item, depth + 1);
    }
  }
  walk(nodes);
  return layers;
}

async function photoshop(bytes, name) {
  const width = bytes.readUInt32BE(18),
    height = bytes.readUInt32BE(14);
  if (!width || !height || width * height > 40000000) throw Error('独立设计稿最多 4000 万像素');
  if (bytes.readUInt16BE(22) !== 8 || bytes.readUInt16BE(24) !== 3)
    throw Error('独立设计稿须为 RGB / 8 位 PSD 或 PSB');
  const psd = readPsd(bytes, {
    skipThumbnail: true,
    skipLinkedFilesData: true,
    useImageData: true,
    useRawData: true,
    totalMemoryLimit: 512 * 1024 * 1024
  });
  const merged = getCompositeImageData(psd);
  if (!merged) throw Error('缺少合成图，请在 Photoshop 启用最大兼容性后保存');
  const profile = profileChunk(psd.imageResources?.iccProfile);
  const raw = sharp(merged.data, { raw: { width, height, channels: 4 } });
  const composite = profile ? sharp(await displayPng(raw, profile)) : raw;
  const boards = [];
  const warnings = [];
  function collect(nodes, inheritedHidden = false) {
    const outside = [];
    for (const layer of nodes) {
      if (!layer.artboard) {
        if (layer.children) {
          const children = collect(layer.children, inheritedHidden || layer.hidden);
          outside.push({ ...layer, children });
        } else outside.push(layer);
        continue;
      }
      const { left, top, right, bottom } = layer.artboard.rect;
      if (
        !layer.id ||
        ![left, top, right, bottom].every(Number.isSafeInteger) ||
        left < 0 ||
        top < 0 ||
        right > width ||
        bottom > height ||
        right <= left ||
        bottom <= top
      )
        throw Error(
          `无法从 PSD 合成预览提取画板「${layer.name}」，请检查画板边界并以最大兼容性保存 PSD`
        );
      if (boards.length >= 100) throw Error('每次交付最多100个画板');
      if (
        boards.some(
          (b) => left < b.x + b.width && right > b.x && top < b.y + b.height && bottom > b.y
        )
      )
        warnings.push(`画板「${layer.name}」与其他画板重叠，交叠区域显示 PSD 中保存的合成画面。`);
      boards.push({
        id: String(layer.id),
        name: layer.name,
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
        hidden: Boolean(inheritedHidden || layer.hidden),
        nodes: layer.children || []
      });
    }
    return outside;
  }
  const outside = collect(psd.children || []);
  if (!boards.length || outside.length)
    boards.push({
      id: 'image',
      name: boards.length ? '画板外图层' : name,
      x: 0,
      y: 0,
      width,
      height,
      nodes: outside
    });
  let remaining = 80000000 - boards.reduce((sum, board) => sum + board.width * board.height, 0);
  if (remaining < 0) throw Error('画板像素过多，请拆分设计稿');
  const budget = {
    reserve(size) {
      if (!Number.isSafeInteger(size) || size > 40000000 || size > remaining)
        throw Object.assign(Error('切图像素超出本次导入限额'), { code: 'SLICE_PIXEL_LIMIT' });
      remaining -= size;
      return size;
    }
  };
  const artboards = [];
  for (const { nodes, ...board } of boards) {
    const preview = await composite
      .clone()
      .extract({ left: board.x, top: board.y, width: board.width, height: board.height })
      .png()
      .toBuffer();
    // A document with no artboards has no implicit artboard background and no
    // neighbouring artboard can contribute pixels to its saved composition.
    const isolatedPreview = boards.length === 1 && board.id === 'image' ? preview : undefined;
    const slices = board.hidden
      ? []
      : await psdSlices(nodes, board, budget, warnings, profile, isolatedPreview, {
          angle: psd.imageResources?.globalAngle ?? 120,
          altitude: psd.imageResources?.globalAltitude ?? 30
        });
    artboards.push({
      ...board,
      preview,
      texts: [],
      layers: boardLayers(nodes, board),
      slices
    });
  }
  return { artboards, composite, warnings };
}

try {
  const { name, source } = workerData,
    bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  let artboards,
    composite,
    warnings = [];
  if (bytes.toString('ascii', 0, 4) === '8BPS')
    ({ artboards, composite, warnings } = await photoshop(bytes, name));
  else {
    if (bytes.length > 25 * 1024 * 1024) throw Error('独立图片最大 25 MiB');
    const { data: preview, info } = await sharp(bytes, { limitInputPixels: 40000000 })
      .rotate()
      .png()
      .toBuffer({ resolveWithObject: true });
    artboards = [
      {
        id: 'image',
        name,
        x: 0,
        y: 0,
        width: info.width,
        height: info.height,
        preview,
        layers: [],
        slices: [],
        texts: []
      }
    ];
    composite = sharp(preview);
  }
  const sourcePreview = await composite
    .resize({ width: 1680, height: 1680, fit: 'inside', withoutEnlargement: true })
    .webp({ lossless: true })
    .toBuffer();
  parentPort.postMessage({ document: name, scope: 'full', warnings, sourcePreview, artboards });
} catch (e) {
  parentPort.postMessage({ error: e.message });
}
