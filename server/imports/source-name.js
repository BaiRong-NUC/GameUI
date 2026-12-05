import path from 'node:path';
import fs from 'node:fs';
import { reject } from '../infra/storage.js';

function extensions(b) {
  if (b.length >= 26 && b.toString('ascii', 0, 4) === '8BPS')
    return b.readUInt16BE(4) === 1 ? ['.psd'] : b.readUInt16BE(4) === 2 ? ['.psb'] : [];
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return ['.png'];
  if (b[0] === 255 && b[1] === 216) return ['.jpg', '.jpeg'];
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP')
    return ['.webp'];
  return [];
}
export function storedExtensions(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(26);
    const length = fs.readSync(fd, header, 0, header.length, 0);
    return extensions(header.subarray(0, length));
  } finally {
    fs.closeSync(fd);
  }
}
export function sourceName(file) {
  if (!extensions(file.buffer).includes(path.extname(file.originalname).toLowerCase()))
    reject(400, '源稿须为内容与扩展名一致的 PSD、PSB、PNG、JPEG 或 WebP');
  return path.basename(file.originalname);
}
export function matchExtension(name, file) {
  const suffix = path.posix.extname(name),
    next = path.extname(file);
  if (
    suffix.toLowerCase() === next.toLowerCase() ||
    [suffix, next].every((s) => /^\.jpe?g$/i.test(s))
  )
    return name;
  return (suffix ? name.slice(0, -suffix.length) : name) + next;
}
