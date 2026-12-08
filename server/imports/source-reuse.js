import { reject } from '../infra/storage.js';

// A reference is scoped to a source the caller may actually download in this project.
function basis(s, c, req, release) {
  const row = c.release(req, release, 'source');
  if (c.document(req, row.doc).doc.pid !== Number(req.params.pid)) reject(404, '源稿不在当前项目');
  const item = row.items.find((i) => i.kind === 'source');
  return item && s.sources.info(c.hash(item));
}

export function sourceBasis(s, c, req) {
  let release = req.body.base;
  if (!release) {
    if (typeof req.body.name !== 'string' || !req.body.name) return null;
    const row = s.one(
      `SELECT r.id FROM releases r JOIN documents d ON d.id=r.doc
        WHERE d.pid=? AND d.name=? ORDER BY r.id DESC LIMIT 1`,
      req.params.pid,
      req.body.name
    );
    release = row?.id;
  }
  const info = release && basis(s, c, req, release);
  if (!info) return null;
  return {
    release,
    hash: info.hash,
    size: info.size,
    parts: s.sources.parts(info.hash).map((p) => [p.offset, p.chunk])
  };
}

export function installSourceReuse(app, s, c, canUpload) {
  app.post('/api/projects/:pid/import/basis', canUpload, (req, res) =>
    res.json(sourceBasis(s, c, req))
  );
}

export function restoreUpload(s, c, req, source) {
  const info = basis(s, c, req, req.body.reuseRelease);
  if (!info || info.hash !== req.body.reuseHash) reject(409, '复用的源稿已变化，请重新提交');
  let ranges;
  try {
    ranges = JSON.parse(req.body.ranges);
  } catch {
    reject(400, '源稿分段无效');
  }
  const size = Number(req.body.sourceSize);
  if (
    !Array.isArray(ranges) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > info.size + source.size
  )
    reject(400, '源稿长度无效');
  let uploaded = 0,
    total = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2) reject(400, '源稿分段无效');
    const [offset, length] = range;
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      offset < -1 ||
      (offset >= 0 && offset + length > info.size)
    )
      reject(400, '源稿分段越界');
    if (offset === -1) uploaded += length;
    total += length;
    if (total > size) reject(400, '源稿分段长度无效');
  }
  if (uploaded !== source.size || total !== size) reject(400, '源稿分段长度不符');
  if (ranges.length === 1 && ranges[0][0] === 0 && size === info.size) {
    if (!source.originalname.toLowerCase().endsWith(info.extension))
      reject(400, '源稿扩展名与内容不符');
    source.hash = info.hash;
    source.buffer = null;
  } else {
    const bytes = Buffer.from(new SharedArrayBuffer(size));
    let dest = 0,
      pos = 0;
    for (const [offset, length] of ranges) {
      if (offset === -1) {
        bytes.set(source.buffer.subarray(pos, pos + length), dest);
        pos += length;
      } else s.sources.copyRange(info.hash, offset, length, bytes, dest);
      dest += length;
    }
    source.buffer = bytes;
  }
}
