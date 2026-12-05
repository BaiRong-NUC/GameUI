import { parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { readPsd, getCompositeImageData, initializeCanvas } from 'ag-psd';
import { psdSlices } from './psd-slices.js';

initializeCanvas(
  () => {
    throw Error('无法解码合成预览');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
);

function boardLayers(nodes, board) {
  const layers = [];
  function walk(nodes) {
    for (const l of nodes) {
      if (l.hidden || /^-(x|slice)-/i.test(l.name)) continue;
      if (l.children) {
        walk(l.children);
        continue;
      }
      const left = Math.max(board.x, l.left),
        top = Math.max(board.y, l.top);
      const width = Math.min(board.x + board.width, l.right) - left,
        height = Math.min(board.y + board.height, l.bottom) - top;
      if (!(width > 0 && height > 0)) continue;
      if (layers.length >= 2000) throw Error('可见图层超过 2000 个，请拆分设计稿');
      const item = {
        type: 'layer',
        layerId: l.id ?? layers.length + 1,
        name: l.name || '未命名',
        x: left - board.x,
        y: top - board.y,
        width,
        height
      };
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
  const composite = sharp(merged.data, { raw: { width, height, channels: 4 } });
  const boards = [];
  function collect(nodes) {
    for (const layer of nodes) {
      if (layer.hidden) continue;
      if (!layer.artboard) {
        if (layer.children) collect(layer.children);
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
        throw Error(`无法从合成预览提取画板「${layer.name}」，请使用 Photoshop 导出交付包`);
      if (boards.length >= 100) throw Error('每次交付最多100个画板');
      if (
        boards.some(
          (b) => left < b.x + b.width && right > b.x && top < b.y + b.height && bottom > b.y
        )
      )
        throw Error('画板重叠，独立预览请使用 Photoshop 导出交付包');
      boards.push({
        id: String(layer.id),
        name: layer.name,
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
        nodes: layer.children || []
      });
    }
  }
  collect(psd.children || []);
  if (!boards.length)
    boards.push({ id: 'image', name, x: 0, y: 0, width, height, nodes: psd.children || [] });
  let remaining = 80000000;
  const budget = {
    count: 0,
    reserve(size) {
      if (!Number.isSafeInteger(size) || size > 40000000 || size > remaining)
        throw Error('画板或切图像素过多，请拆分设计稿');
      remaining -= size;
      return size;
    }
  };
  const artboards = [];
  for (const { nodes, ...board } of boards) {
    budget.reserve(board.width * board.height);
    const preview = await composite
      .clone()
      .extract({ left: board.x, top: board.y, width: board.width, height: board.height })
      .png()
      .toBuffer();
    artboards.push({
      ...board,
      preview,
      texts: [],
      layers: boardLayers(nodes, board),
      slices: await psdSlices(nodes, board, budget)
    });
  }
  return { artboards, composite };
}

try {
  const { name, source } = workerData,
    bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  let artboards, composite;
  if (bytes.toString('ascii', 0, 4) === '8BPS')
    ({ artboards, composite } = await photoshop(bytes, name));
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
  parentPort.postMessage({ document: name, scope: 'full', warnings: [], sourcePreview, artboards });
} catch (e) {
  parentPort.postMessage({ error: e.message });
}
