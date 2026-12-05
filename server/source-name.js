import path from 'node:path';
import { reject } from './storage.js';

export function sourceName(file) {
  const b = file.buffer,
    ext = path.extname(file.originalname).toLowerCase();
  let valid = [];
  if (b.length >= 26 && b.toString('ascii', 0, 4) === '8BPS')
    valid = b.readUInt16BE(4) === 1 ? ['.psd'] : b.readUInt16BE(4) === 2 ? ['.psb'] : [];
  else if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) valid = ['.png'];
  else if (b[0] === 255 && b[1] === 216) valid = ['.jpg', '.jpeg'];
  else if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP')
    valid = ['.webp'];
  if (!valid.includes(ext)) reject(400, '源稿须为内容与扩展名一致的 PSD、PSB、PNG、JPEG 或 WebP');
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
