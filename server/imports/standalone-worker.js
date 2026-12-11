import { parentPort, workerData } from 'node:worker_threads';
import { openImage } from '../infra/image.js';
import { readPsd, initializeCanvas } from 'ag-psd';
import { previewWithoutHelpers, psdSlices } from './psd-slices.js';
import { inspectionContentBounds, prepareFrames, publishedName } from './psd-markers.js';
import { profileChunk } from './psd-color.js';
import { psdComposite } from './psd-composite.js';
import { psbInput } from './psb-input.js';
import { shapeMetadata } from './layers.js';
import { psdTextMetadata } from './text-metadata.js';

initializeCanvas(
  () => {
    throw Error('无法解码合成预览');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
);

function boardLayers(nodes, board, globalAngle) {
  const layers = [];
  let syntheticId = -1;
  function walk(nodes, parent, depth = 0) {
    let base;
    for (const l of nodes) {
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
        name: publishedName(l),
        ...(Number.isFinite(l.opacity) && { opacity: l.opacity }),
        x,
        y,
        width,
        height
      };
      if (l.publishedBounds) {
        if (!l.sliceFrame && !l.children) item.contentBounds = { x, y, width, height };
        Object.assign(item, l.publishedBounds);
      }
      if (parent) Object.assign(item, { parentId: parent.layerId, depth });
      if (l.sliceKey) item.sliceKey = l.sliceKey;
      if (
        l.coveredBySlice ||
        parent?.coveredBySlice ||
        (parent?.type === 'group' && parent.sliceKey)
      )
        item.coveredBySlice = true;
      if (l.hidden || parent?.hidden || board.hidden || (l.clipping && base?.hidden))
        item.hidden = true;
      if (l.blendMode && !['normal', 'pass through'].includes(l.blendMode))
        item.blendMode = l.blendMode;
      if (l.clipping) {
        item.clipping = true;
        item.clipBaseId = base?.layerId;
      } else base = item;
      if (l.mask || l.realMask)
        item.pixelMask = (l.realMask ?? l.mask).disabled ? '已停用' : '已启用';
      if (l.vectorMask) item.vectorMask = l.vectorMask.disable ? '已停用' : '已启用';
      if ((l.vectorFill || l.text) && Number.isFinite(l.fillOpacity))
        item.fillOpacity = l.fillOpacity;
      if (item.type === 'shape') {
        const contentBounds = inspectionContentBounds(l, board);
        if (contentBounds) item.contentBounds = contentBounds;
        const origins = l.vectorOrigination?.keyDescriptorList;
        const origin = origins?.length === 1 && origins[0];
        Object.assign(
          item,
          shapeMetadata({
            vectorFill: l.vectorFill,
            vectorStroke: l.vectorStroke,
            shapeRadii: origin && !origin.keyShapeInvalidated && origin.keyOriginRRectRadii
          })
        );
      }
      if (l.effects) {
        item.styleDetails = l.effects;
        if (
          Object.values(l.effects)
            .flat()
            .some((fx) => fx?.useGlobalLight)
        )
          item.globalAngle = globalAngle;
        item.effects = Object.keys(l.effects)
          .filter((k) => !['disabled', 'scale'].includes(k))
          .join('、');
      }
      if (l.adjustment) item.adjustment = l.adjustment.type;
      if (l.sliceWarning) item.sliceWarning = l.sliceWarning;
      if (l.text) Object.assign(item, psdTextMetadata(l.text));
      if (l.sliceHelper || parent?.helper) item.helper = true;
      if (!item.helper) layers.push(item);
      if (l.children) walk(l.children, item, depth + 1);
    }
  }
  walk(nodes);
  return layers;
}

async function photoshop(bytes, name) {
  const width = bytes.readUInt32BE(18),
    height = bytes.readUInt32BE(14);
  if (!width || !height) throw Error('设计稿画布宽高须大于零');
  if (bytes.readUInt16BE(22) !== 8 || bytes.readUInt16BE(24) !== 3)
    throw Error('独立设计稿须为 RGB / 8 位 PSD 或 PSB');
  const psd = readPsd(psbInput(bytes), {
    skipThumbnail: true,
    skipLinkedFilesData: true,
    useImageData: true,
    useRawData: true,
    totalMemoryLimit: undefined
  });
  const profile = profileChunk(psd.imageResources?.iccProfile);
  parentPort.postMessage({ progress: 10 });
  const warnings = [];
  const light = {
    angle: psd.imageResources?.globalAngle ?? 120,
    altitude: psd.imageResources?.globalAltitude ?? 30
  };
  const dirty = prepareFrames(psd);
  const region = await psdComposite(psd, profile, previewWithoutHelpers(psd, dirty, light));
  parentPort.postMessage({ progress: 20 });
  const boards = [];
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
  const artboards = [];
  function layerCount(nodes) {
    return nodes.reduce((n, layer) => n + 1 + (layer.children ? layerCount(layer.children) : 0), 0);
  }
  const work = boards.map((b) => 1 + layerCount(b.nodes));
  const total = work.reduce((a, b) => a + b, 0);
  let completed = 0,
    lastProgress = 20;
  function advance(units) {
    completed += units;
    const percent = 20 + Math.floor((70 * completed) / total);
    if (percent > lastProgress) {
      parentPort.postMessage({ progress: percent });
      lastProgress = percent;
    }
  }
  for (const { nodes, ...board } of boards) {
    const boardEnd = completed + work[artboards.length];
    const preview = await region({
      left: board.x,
      top: board.y,
      width: board.width,
      height: board.height
    })
      .png()
      .toBuffer();
    // A document with no artboards has no implicit artboard background and no
    // neighbouring artboard can contribute pixels to its saved composition.
    const isolatedPreview = boards.length === 1 && board.id === 'image' ? preview : undefined;
    const slices = await psdSlices(nodes, board, warnings, profile, isolatedPreview, light, () =>
      advance(1)
    );
    artboards.push({
      ...board,
      reviewMarkedOnly: true,
      preview,
      texts: [],
      layers: boardLayers(nodes, board, light.angle),
      slices
    });
    advance(boardEnd - completed);
  }
  return { artboards, composite: region({ left: 0, top: 0, width, height }), warnings };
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
    const { data: preview, info } = await openImage(bytes)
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
    composite = openImage(preview);
  }
  const sourcePreview = await composite
    .resize({ width: 1680, height: 1680, fit: 'inside', withoutEnlargement: true })
    .webp({ lossless: true })
    .toBuffer();
  parentPort.postMessage({ document: name, scope: 'full', warnings, sourcePreview, artboards });
} catch (e) {
  parentPort.postMessage({ error: e.message });
}
