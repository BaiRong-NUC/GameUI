const sha256 = require('./sha256.js');
const { strToU8 } = require('./fflate.js');

// Plugin ZIPs store PNGs without compression. Keep every ZIP header and the central
// directory verbatim so the server can restore the exact downloadable archive.
function deltaUpload(bytes, hashes) {
  if (!hashes?.length) return null;
  const allowed = new Map();
  for (const hash of hashes) allowed.set(hash, (allowed.get(hash) || 0) + 1);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = [],
    literals = [];
  let pos = 0,
    start = 0,
    reused = 0;
  function literal(end) {
    if (end === start) return;
    parts.push(end - start);
    literals.push(bytes.subarray(start, end));
  }
  while (pos + 30 <= bytes.length && view.getUint32(pos, true) === 0x04034b50) {
    if (view.getUint16(pos + 6, true) & 8) return null;
    const size = view.getUint32(pos + 18, true);
    const data = pos + 30 + view.getUint16(pos + 26, true) + view.getUint16(pos + 28, true);
    if (data + size > bytes.length) return null;
    if (size > 80 && !view.getUint16(pos + 8, true) && view.getUint32(data) === 0x89504e47) {
      const hash = sha256(bytes.subarray(data, data + size));
      if (allowed.get(hash)) {
        literal(data);
        parts.push(hash);
        allowed.set(hash, allowed.get(hash) - 1);
        start = data + size;
        reused++;
      }
    }
    pos = data + size;
  }
  if (!reused) return null;
  literal(bytes.length);
  const header = strToU8(JSON.stringify(parts));
  const size = literals.reduce((sum, block) => sum + block.length, 4 + header.length);
  if (size >= bytes.length || header.length > 4 * 1024 * 1024) return null;
  const body = new Uint8Array(size);
  new DataView(body.buffer).setUint32(0, header.length);
  body.set(header, 4);
  let offset = 4 + header.length;
  for (const block of literals) {
    body.set(block, offset);
    offset += block.length;
  }
  return { body, reused };
}
module.exports = { deltaUpload };
