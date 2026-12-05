import { parentPort, workerData } from 'node:worker_threads';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
try {
  const max = 256 * 1024 * 1024;
  let total = 0,
    count = 0;
  const names = new Set();
  const entries = unzipSync(new Uint8Array(workerData), {
    filter: (f) => {
      if (++count > 2000) throw Error('ZIP 条目最多 2000 个');
      const parts = f.name.replaceAll('\\', '/').split('/');
      if (
        parts[0] === '' ||
        parts.some((p) => p === '..' || p === '.' || /[\x00-\x1f:*?"<>|]/.test(p)) ||
        f.name.length > 240
      )
        throw Error('ZIP 含不安全或过长路径');
      total += f.originalSize;
      if (total > max) throw Error('ZIP 解压后最多 256 MiB');
      if (f.name.endsWith('/') || parts[0] === '__MACOSX' || parts.at(-1).startsWith('.'))
        return false;
      if (!/\.(png|jpe?g|webp)$/i.test(f.name)) return false;
      if (f.originalSize > 25 * 1024 * 1024) throw Error('单张切图最多 25 MiB');
      const normalized = parts.join('/').toLowerCase();
      if (names.has(normalized)) throw Error('ZIP 中存在重复或仅大小写不同的资源路径');
      names.add(normalized);
      return true;
    }
  });
  const images = [];
  for (const [name, data] of Object.entries(entries)) {
    const meta = await sharp(data, { limitInputPixels: 40000000 }).metadata();
    if (!['png', 'jpeg', 'webp'].includes(meta.format))
      throw Error('图片格式与内容不匹配：' + name);
    if (images.length >= 500) throw Error('每包最多 500 张切图');
    if (!{ png: /\.png$/i, jpeg: /\.jpe?g$/i, webp: /\.webp$/i }[meta.format].test(name))
      throw Error('图片扩展名错误：' + name);
    images.push({
      name: name.replaceAll('\\', '/'),
      bytes: data,
      width: meta.width,
      height: meta.height
    });
  }
  if (!images.length) throw Error('ZIP 内未发现 PNG/JPG/WebP 切图');
  parentPort.postMessage({ images });
} catch (e) {
  parentPort.postMessage({ error: e.message });
}
