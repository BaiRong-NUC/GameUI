import fs from 'node:fs/promises';
import { reject } from '../infra/storage.js';

export function pluginImageHashes(c, req, options) {
  if (!Number(options.base) || !Number(options.doc)) return [];
  const row = c.release(req, options.base, 'source');
  if (
    row.doc !== Number(options.doc) ||
    c.document(req, row.doc).doc.pid !== Number(req.params.pid)
  )
    reject(409, '复用底本与目标文件不符');
  return row.items.filter((item) => ['board', 'slice'].includes(item.kind)).map(c.hash);
}

export async function restorePluginZip(s, wire, hashes) {
  const headerSize = wire.length >= 4 ? wire.readUInt32BE(0) : 0;
  if (!headerSize || headerSize > 4 * 1024 * 1024 || headerSize + 4 > wire.length)
    reject(400, '增量包头无效');
  let parts;
  try {
    parts = JSON.parse(wire.toString('utf8', 4, 4 + headerSize));
  } catch {
    reject(400, '增量包头无效');
  }
  if (!Array.isArray(parts) || parts.length > 2 * hashes.length + 1) reject(400, '增量包分段无效');
  const allowed = new Map();
  for (const hash of hashes) allowed.set(hash, (allowed.get(hash) || 0) + 1);
  const sizes = new Map();
  let pos = 4 + headerSize,
    total = wire.length - pos;
  for (const part of parts) {
    if (typeof part === 'string' && allowed.get(part)) {
      allowed.set(part, allowed.get(part) - 1);
      if (!sizes.has(part)) sizes.set(part, (await fs.stat(s.blob(part))).size);
      total += sizes.get(part);
    } else if (Number.isSafeInteger(part) && part > 0 && pos + part <= wire.length) {
      pos += part;
    } else reject(400, '复用图片或分段无效');
  }
  if (pos !== wire.length) reject(400, '增量包长度不符');
  const result = Buffer.from(new SharedArrayBuffer(total));
  pos = 4 + headerSize;
  let offset = 0;
  for (const part of parts) {
    if (typeof part === 'number') {
      wire.copy(result, offset, pos, pos + part);
      pos += part;
      offset += part;
    } else {
      const end = offset + sizes.get(part);
      const file = await fs.open(s.blob(part), 'r');
      try {
        while (offset < end) {
          const { bytesRead } = await file.read(
            result,
            offset,
            Math.min(4 * 1024 * 1024, end - offset)
          );
          if (!bytesRead) throw Error('复用图片读取不完整');
          offset += bytesRead;
        }
      } finally {
        await file.close();
      }
    }
  }
  return result;
}
