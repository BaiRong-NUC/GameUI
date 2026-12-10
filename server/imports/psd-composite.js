import { openImage } from '../infra/image.js';
import { getCompositeImageData } from 'ag-psd';
import { displayPng } from './psd-color.js';

// The saved RGB composite is planar. Decode horizontal bands so an expansive
// PSB never needs a single width × height RGBA allocation in JavaScript.
function compositeBands(psd, bandHeight) {
  const { width, height, channels, rawCompositeData } = psd;
  const data = Buffer.from(
    rawCompositeData.buffer,
    rawCompositeData.byteOffset,
    rawCompositeData.byteLength
  );
  const compression = data.readUInt16BE(0);
  if (compression !== 0 && compression !== 1) throw Error('不支持此 PSD 合成图压缩方式');
  const entry = psd.rawCompositeDataInfo.large ? 4 : 2;
  const rowLength = (channel, y) => data.readUIntBE(2 + (channel * height + y) * entry, entry);
  let offset = 2 + (compression ? channels * height * entry : 0);
  const cursors = [];
  for (let channel = 0; channel < channels; channel++) {
    cursors.push(offset);
    if (compression) {
      if (offset > data.length) throw Error('PSD 合成图数据不完整');
      for (let y = 0; y < height; y++) {
        const length = rowLength(channel, y);
        if (length < 2 * Math.ceil(width / 128)) throw Error('PSD 合成图行数据不完整');
        offset += length;
      }
    } else offset += width * height;
  }
  if (offset > data.length) throw Error('PSD 合成图数据不完整');

  return function readBand(top) {
    const rows = Math.min(bandHeight, height - top);
    const tables = [data.subarray(0, 2)],
      planes = [];
    for (let c = 0; c < channels; c++) {
      let size = rows * width;
      if (compression) {
        const table = 2 + (c * height + top) * entry;
        tables.push(data.subarray(table, table + rows * entry));
        size = 0;
        for (let y = top; y < top + rows; y++) size += rowLength(c, y);
      }
      planes.push(data.subarray(cursors[c], cursors[c] + size));
      cursors[c] += size;
    }
    return getCompositeImageData({
      ...psd,
      height: rows,
      rawCompositeData: Buffer.concat([...tables, ...planes])
    });
  };
}

export async function psdComposite(psd, profile, cleanBand) {
  if (!psd.rawCompositeData?.length) throw Error('缺少合成图，请在 Photoshop 启用最大兼容性后保存');
  const { width, height } = psd;
  // Keep each decoded RGB band near 16 MiB, independent of the document area.
  const bandHeight = Math.max(1, Math.floor((4 * 1024 * 1024) / width));
  const raw = (image) =>
    openImage(image.data, { raw: { width, height: image.height, channels: 4 } });
  if (height <= bandHeight) {
    const decoded = getCompositeImageData(psd);
    await cleanBand?.(decoded, 0);
    const image = raw(decoded);
    const composite = profile ? openImage(await displayPng(image, profile)) : image;
    return (rect) => composite.clone().extract(rect);
  }
  const readBand = compositeBands(psd, bandHeight);
  const bands = [];
  for (let top = 0; top < height; top += bandHeight) {
    const decoded = readBand(top);
    await cleanBand?.(decoded, top);
    bands.push(await displayPng(raw(decoded), profile));
  }
  return (rect) => {
    const first = Math.floor(rect.top / bandHeight);
    const end = Math.ceil((rect.top + rect.height) / bandHeight);
    const strips = bands.slice(first, end);
    const image =
      strips.length === 1
        ? openImage(strips[0])
        : openImage(strips, { join: { across: 1, valign: 'top' } });
    return image.extract({ ...rect, top: rect.top - first * bandHeight });
  };
}
