import { parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { readPsd, initializeCanvas } from 'ag-psd';

initializeCanvas(
  () => {
    throw Error('无法解码合成预览');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
);
// Standalone PSDs have one flattened canvas. Positions below are document pixels.
function composite(bytes, layers) {
  const width = bytes.readUInt32BE(18),
    height = bytes.readUInt32BE(14);
  if (!width || !height || width * height > 40000000) throw Error('独立设计稿最多 4000 万像素');
  if (bytes.readUInt16BE(22) !== 8 || bytes.readUInt16BE(24) !== 3)
    throw Error('独立设计稿须为 RGB / 8 位 PSD 或 PSB');
  const psd = readPsd(bytes, {
    skipLayerImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    useImageData: true
  });
  if (!psd.imageData) throw Error('缺少合成图，请在 Photoshop 启用最大兼容性后保存');
  function walk(nodes) {
    for (const l of nodes || []) {
      if (l.hidden) continue;
      if (l.children) {
        walk(l.children);
        continue;
      }
      const x = Math.max(0, l.left),
        y = Math.max(0, l.top),
        w = Math.min(width, l.right) - x,
        h = Math.min(height, l.bottom) - y;
      if (!(w > 0 && h > 0)) continue;
      if (layers.length >= 2000) throw Error('可见图层超过 2000 个，请拆分设计稿');
      const item = {
        type: 'layer',
        layerId: l.id ?? layers.length + 1,
        name: l.name || '未命名',
        x,
        y,
        width: w,
        height: h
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
  walk(psd.children);
  return sharp(Buffer.from(psd.imageData.data), { raw: { width, height, channels: 4 } });
}
try {
  const { name, source } = workerData,
    bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength),
    layers = [];
  const isPsd = bytes.toString('ascii', 0, 4) === '8BPS';
  if (!isPsd && bytes.length > 25 * 1024 * 1024) throw Error('独立图片最大 25 MiB');
  const image = isPsd
    ? composite(bytes, layers)
    : sharp(bytes, { limitInputPixels: 40000000 }).rotate();
  const { data: preview, info } = await image.png().toBuffer({ resolveWithObject: true });
  const sourcePreview = await sharp(preview)
    .resize({ width: 1680, height: 1680, fit: 'inside', withoutEnlargement: true })
    .webp({ lossless: true })
    .toBuffer();
  parentPort.postMessage({
    document: name,
    scope: 'full',
    warnings: [],
    sourcePreview,
    artboards: [
      {
        id: 'image',
        name,
        x: 0,
        y: 0,
        width: info.width,
        height: info.height,
        preview,
        layers,
        slices: [],
        texts: []
      }
    ]
  });
} catch (e) {
  parentPort.postMessage({ error: e.message });
}
