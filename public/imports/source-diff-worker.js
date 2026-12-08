import '../vendor/sha256.js';
import { chunks } from '../shared/source-chunks.js';

self.onmessage = ({ data: { file, basis } }) => {
  const reader = new FileReaderSync();
  const offsets = new Map();
  // Pop in original file order, including repeated identical blocks.
  for (let i = basis.parts.length - 1; i >= 0; i--) {
    const [offset, hash] = basis.parts[i];
    if (!offsets.has(hash)) offsets.set(hash, []);
    offsets.get(hash).push(offset);
  }
  const ranges = [],
    uploads = [];
  let offset = 0,
    uploaded = 0;
  while (offset < file.size) {
    const end = Math.min(file.size, offset + 8 * 1024 * 1024);
    const window = new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, end)));
    for (const block of chunks(window)) {
      if (offset + block.length === end && end < file.size) break;
      const match = offsets.get(self.sha256(block))?.pop() ?? -1;
      const last = ranges.at(-1);
      if (last && (match === -1 ? last[0] === -1 : last[0] >= 0 && last[0] + last[1] === match))
        last[1] += block.length;
      else ranges.push([match, block.length]);
      if (match === -1) {
        const previous = uploads.at(-1);
        if (previous?.[1] === offset) previous[1] += block.length;
        else uploads.push([offset, offset + block.length]);
        uploaded += block.length;
      }
      offset += block.length;
    }
    self.postMessage({ progress: Math.floor((offset / file.size) * 100) });
  }
  self.postMessage({ ranges, uploads, uploaded });
};
