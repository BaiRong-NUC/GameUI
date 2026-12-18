import multer from 'multer';
import { mkdtemp, open, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { reject } from '../infra/storage.js';

const idleMessage = '上传中断，连续 120 秒未收到数据，请检查网络后重新上传。';

// Time only the incoming body. A large upload can take hours and the final
// disk write may still be pending after the last byte has arrived.
export async function receiveUpload(req, res, read) {
  if (req.destroyed) reject(400, '上传中断，请重新上传。');
  let timedOut = false;
  const idle = setTimeout(() => {
    if (req.complete || req.destroyed) return;
    // The disk writer can pause the request while it drains its buffer.
    if (req.isPaused()) return idle.refresh();
    timedOut = true;
    res.status(408).set('Connection', 'close').json({ error: idleMessage });
    req.destroy();
  }, 120_000);
  const refresh = () => idle.refresh();
  req.on('data', refresh);
  req.on('resume', refresh);
  try {
    await read();
  } catch (error) {
    if (timedOut) reject(408, idleMessage);
    if (error.code === 'ECONNRESET' || error.message === 'Request aborted')
      reject(400, '上传中断，请检查网络后重新上传。');
    throw error;
  } finally {
    clearTimeout(idle);
    req.off('data', refresh);
    req.off('resume', refresh);
  }
}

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
    await receiveUpload(req, res, () => promisify(receive)(req, res));
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

export async function uploadDelivery(req, res, next) {
  let directory;
  try {
    directory = await stageDelivery(req, res);
    for (const file of Object.values(req.files ?? {}).flat()) file.buffer = await readUpload(file);
  } catch (error) {
    if (res.writableEnded || res.destroyed) return;
    throw error;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
  next();
}
