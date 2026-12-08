import { largeAdditionalInfoKeys, largeAdditionalInfoKeysObserved } from 'ag-psd/dist/helpers.js';

// ag-psd handles PSB headers but rejects section lengths with a nonzero high word.
// Embedded smart-object documents are optional for reading saved layer pixels.
// Omit only those payloads from the decoder's view; storage receives the original.
export function psbInput(bytes) {
  if (bytes.length <= 0xffffffff || bytes.readUInt16BE(4) !== 2) return bytes;
  let start = 26;
  for (let i = 0; i < 2; i++) start += 4 + bytes.readUInt32BE(start);
  const length = Number(bytes.readBigUInt64BE(start));
  if (length <= 0xffffffff) return bytes;
  const end = start + 8 + length;
  if (end > bytes.length) throw Error('PSB 图层区数据不完整');
  const layerBytes = Number(bytes.readBigUInt64BE(start + 8));
  let pos = start + 16 + layerBytes + (layerBytes % 2);
  if (pos + 4 > end) return bytes;
  pos += 4 + bytes.readUInt32BE(pos);
  const parts = [];
  let keep = start + 8;
  while (pos < end) {
    if (bytes[pos] === 0) {
      pos++;
      continue;
    }
    const sig = bytes.toString('ascii', pos, pos + 4);
    const key = bytes.toString('ascii', pos + 4, pos + 8);
    if (pos + 12 > end || !['8BIM', '8B64'].includes(sig)) throw Error('PSB 图层扩展区无效');
    let wide = sig === '8B64' || largeAdditionalInfoKeys.includes(key);
    if (sig === '8BIM' && largeAdditionalInfoKeysObserved.includes(key)) {
      const next = bytes.toString('ascii', pos + 12, pos + 16);
      wide = bytes.readUInt32BE(pos + 8) === 0 && !['8BIM', '8B64'].includes(next);
    }
    const size = wide ? Number(bytes.readBigUInt64BE(pos + 8)) : bytes.readUInt32BE(pos + 8);
    const next = pos + (wide ? 16 : 12) + size + (size % 2);
    if (next > end) throw Error('PSB 图层扩展区数据不完整');
    if (['lnkD', 'lnk2', 'lnk3', 'lnkE'].includes(key)) {
      parts.push(bytes.subarray(keep, pos));
      keep = next;
    }
    pos = next;
  }
  parts.push(bytes.subarray(keep, end));
  const compactLength = parts.reduce((sum, part) => sum + part.length, 0);
  if (compactLength > 0xffffffff) throw Error('此 PSB 的图层记录超过解码器可读取的范围');
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(compactLength));
  return Buffer.concat([bytes.subarray(0, start), size, ...parts, bytes.subarray(end)]);
}
