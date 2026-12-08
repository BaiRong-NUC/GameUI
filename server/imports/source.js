import { openImage } from '../infra/image.js';
import { initializeCanvas, readPsd } from 'ag-psd';
import { layersFromPsd } from './layers.js';
import { psbInput } from './psb-input.js';

// useImageData exposes pixels directly, so the worker needs no native canvas window.
initializeCanvas(
  () => {
    throw Error('无法解码此源稿的合成预览');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
);
export async function readSource(input) {
  if (!input) return { layers: new Map(), preview: null };
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.toString('ascii', 0, 4) !== '8BPS') {
    const raster = openImage(bytes);
    const { format } = await raster.metadata();
    if (!['png', 'jpeg', 'webp'].includes(format)) throw Error('源图须为 PNG、JPEG 或 WebP');
    return {
      layers: new Map(),
      preview: await raster
        .rotate()
        .resize({ width: 1680, height: 1680, fit: 'inside', withoutEnlargement: true })
        .webp({ lossless: true })
        .toBuffer()
    };
  }
  const options = {
    skipLayerImageData: true,
    skipThumbnail: true,
    totalMemoryLimit: undefined,
    skipLinkedFilesData: true,
    useImageData: true
  };
  const canDecode =
    bytes.length >= 26 &&
    bytes.readUInt16BE(22) === 8 &&
    bytes.readUInt16BE(24) === 3;
  let psd;
  const decoderInput = psbInput(bytes);
  if (canDecode) {
    try {
      psd = readPsd(decoderInput, options);
    } catch {
      /* Some PSBs only carry layer metadata. */
    }
  }
  psd ??= readPsd(decoderInput, { ...options, skipCompositeImageData: true });
  let preview = null;
  if (psd.imageData) {
    preview = await openImage(
      Buffer.from(
        psd.imageData.data.buffer,
        psd.imageData.data.byteOffset,
        psd.imageData.data.byteLength
      ),
      { raw: { width: psd.width, height: psd.height, channels: 4 } }
    )
      .resize({ width: 1680, height: 1680, fit: 'inside', withoutEnlargement: true })
      .webp({ lossless: true })
      .toBuffer();
  }
  return { layers: layersFromPsd(psd), preview };
}
