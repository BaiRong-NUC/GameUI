import multer from 'multer';
import { mkdtemp, open, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Stage multipart streams on disk. The parser worker and the source archive then
// share one read-only copy instead of cloning a potentially large PSB.
export async function readUpload(file) {
  const input = await open(file.path, 'r');
  try {
    const bytes = Buffer.from(new SharedArrayBuffer(file.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await input.read(
        bytes,
        offset,
        Math.min(4 * 1024 * 1024, bytes.length - offset),
        offset
      );
      if (!bytesRead) throw Error('上传文件读取不完整');
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await input.close();
  }
}

export async function stageDelivery(req, res, parent = os.tmpdir()) {
  const directory = await mkdtemp(path.join(parent, 'gameui-upload-'));
  try {
    const receive = multer({
      dest: directory,
      limits: { fieldSize: Infinity },
      defParamCharset: 'utf8'
    }).fields([
      { name: 'archive', maxCount: 1 },
      { name: 'source', maxCount: 1 }
    ]);
    await new Promise((resolve, reject) =>
      receive(req, res, (err) => (err ? reject(err) : resolve()))
    );
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

export async function uploadDelivery(req, res, next) {
  const directory = await stageDelivery(req, res);
  try {
    for (const file of Object.values(req.files ?? {}).flat()) file.buffer = await readUpload(file);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
  next();
}
