import { capabilities } from '../identity/auth.js';
import { matchExtension, storedExtensions } from '../imports/source-name.js';
import { reject } from '../infra/storage.js';
import { itemFor } from '../releases/catalog.js';
import { fillLegacyBoardFrames } from '../releases/partial-boards.js';
import {
  assetDownloadPath,
  canDownloadSlices,
  deliverySlices
} from '../../public/shared/delivery-slices.js';
import fs from 'node:fs';
import path from 'node:path';
import { imagePreview, openImage } from '../infra/image.js';
import { Zip, ZipPassThrough } from 'fflate';
import { pipeline } from 'node:stream/promises';
import { PDFDocument } from 'pdf-lib';

const pngOptions = new Map([
  ['none', { compressionLevel: 0 }],
  ['low', { palette: true, colours: 64, quality: 55 }],
  ['normal', { palette: true, colours: 128, quality: 80 }],
  ['high', { palette: true, colours: 256, quality: 100 }],
  ['standard', { compressionLevel: 6 }],
  ['small', { compressionLevel: 9 }]
]);

// Resolve collisions after filtering and applying platform suffixes. A single
// selection always gets the original filename, even if another layer shares it.
function separateDuplicatePaths(entries) {
  const pathKey = (name) => name.normalize().toLowerCase();
  const groups = Map.groupBy(entries, (entry) => pathKey(entry.name));
  const used = new Set(groups.keys());
  for (const group of groups.values()) {
    if (group.length === 1) continue;
    for (const entry of group) {
      const { dir, base } = path.posix.parse(entry.name);
      const { key, id } = entry.item;
      const folder = `layer-${/^\d+$/.test(key) ? key : id}`;
      let candidate = path.posix.join(dir, folder, base);
      // A custom delivery can already contain a directory with this name.
      for (let n = 2; used.has(pathKey(candidate)); n++)
        candidate = path.posix.join(dir, `${folder}-${n}`, base);
      used.add(pathKey(candidate));
      entry.name = candidate;
    }
  }
}

async function* encodeSlice(file, width, height, format, compression) {
  const image = openImage(file).resize(width, height, { fit: 'fill' });
  switch (format) {
    case 'png':
      yield* image.png(pngOptions.get(compression));
      return;
    case 'jpg':
      yield* image
        .flatten({ background: '#fff' })
        .jpeg({ quality: 90, chromaSubsampling: '4:4:4' });
      return;
    case 'webp':
      yield* image.webp({ lossless: true, effort: compression === 'small' ? 6 : 3 });
      return;
    case 'avif':
      yield* image.avif({ quality: 80, effort: 4, chromaSubsampling: '4:4:4' });
      return;
    case 'svg': {
      const png = await image.png().toBuffer();
      yield Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" xlink:href="data:image/png;base64,${png.toString('base64')}"/></svg>`
      );
      return;
    }
    case 'pdf': {
      const pdf = await PDFDocument.create();
      const bitmap = await pdf.embedPng(await image.png().toBuffer());
      pdf.addPage([width, height]).drawImage(bitmap, { x: 0, y: 0, width, height });
      yield await pdf.save();
    }
  }
}

export function installAssetDownloads(app, s, c) {
  app.get('/api/releases/:id/assets/:aid/preview', async (req, res) => {
    const row = c.release(req, req.params.id),
      item = itemFor(row, req.params.aid);
    if (item.kind === 'archive') reject(404, '交付包没有图片预览');
    if (item.kind === 'source') {
      const preview = s.one('SELECT hash FROM source_previews WHERE version=?', item.version);
      if (!preview) reject(404, '该源稿没有可读取的合成预览');
      return res.type('webp').sendFile(s.blob(preview.hash), { dotfiles: 'allow' });
    }
    const thumb = req.query.thumb === '1';
    if (
      !thumb &&
      item.kind === 'board' &&
      capabilities[c.document(req, row.doc).role].includes('source')
    )
      return res.type('png').sendFile(c.file(item), { dotfiles: 'allow' });
    const buffer = await imagePreview(c.file(item), thumb);
    res.type('webp').send(buffer);
  });
  app.get('/api/releases/:id/assets/:aid/file', async (req, res) => {
    const row = c.release(req, req.params.id),
      item = itemFor(row, req.params.aid);
    c.releaseAccess(req, row, item.kind === 'slice' ? 'slice' : 'source');
    if (item.kind === 'slice') {
      if (item.hidden) reject(400, '隐藏图层不参与导出');
      await fillLegacyBoardFrames(s, row.items);
      if (!deliverySlices(row.items).includes(item)) reject(400, '该图层未标记为切图');
    }
    const hash = c.hash(item),
      file = s.blob(hash);
    let name = path.basename(assetDownloadPath(item));
    if (item.kind === 'source') {
      const info = s.sources.info(hash);
      if (info) {
        res.attachment(matchExtension(name, 'source' + info.extension));
        res.set('Accept-Ranges', 'bytes');
        const etag = `"${hash}"`;
        res.set('ETag', etag);
        if (req.fresh) return res.status(304).end();
        const range =
          req.headers['if-range'] && req.headers['if-range'] !== etag ? null : req.range(info.size);
        if (range === -1) return res.status(416).set('Content-Range', `bytes */${info.size}`).end();
        let start = 0,
          end = info.size - 1;
        if (range?.type === 'bytes' && range.length === 1) {
          ({ start, end } = range[0]);
          res.status(206).set('Content-Range', `bytes ${start}-${end}/${info.size}`);
        }
        res.set('Content-Length', String(end - start + 1));
        if (req.method === 'HEAD') return res.end();
        return pipeline(s.sources.stream(hash, start, end), res);
      }
      const [ext] = storedExtensions(file);
      if (ext) name = matchExtension(name, 'source' + ext);
    }
    res.download(file, name, { dotfiles: 'allow' });
  });
  app.get('/api/releases/:id/slices.zip', async (req, res) => {
    const row = c.release(req, req.params.id, 'slice');
    await fillLegacyBoardFrames(s, row.items);
    let slices = deliverySlices(row.items);
    if (req.query.ids) {
      const ids = String(req.query.ids).split(',').map(Number);
      slices = slices.filter((i) => ids.includes(i.id));
      if (!slices.length || slices.length !== new Set(ids).size)
        reject(400, '请选择当前版本的切图');
    }
    slices = slices.filter((item) => !item.hidden);
    if (!slices.length) reject(404, '当前范围没有可导出的可见切图');
    const configured = req.query.format !== undefined;
    const { format = 'png', platform = 'web', compression = 'standard' } = req.query;
    const scales = [
      ...new Set(
        String(req.query.scales ?? '1')
          .split(',')
          .map(Number)
      )
    ];
    if (
      configured &&
      (!['png', 'jpg', 'webp', 'avif', 'svg', 'pdf'].includes(format) ||
        !['web', 'ios', 'android'].includes(platform) ||
        !(format === 'png'
          ? pngOptions.has(compression)
          : ['standard', 'small'].includes(compression)) ||
        !scales.every((n) => [1, 1.5, 2, 3, 4].includes(n)))
    )
      reject(400, '下载配置无效');
    function dimensions(item, scale) {
      const factor =
        item.designScale?.factor ||
        row.items.find((b) => b.kind === 'board' && b.key === item.board)?.designScale?.factor ||
        1;
      return [item.width, item.height].map((n) => Math.max(1, Math.round((n * scale) / factor)));
    }
    const entries = [];
    for (const item of slices) {
      const name = assetDownloadPath(item);
      if (!configured) {
        entries.push({ item, name });
        continue;
      }
      const base = name.replace(/\.[^/.]+$/, '');
      for (const scale of scales) {
        const [width, height] = dimensions(item, scale);
        if (
          !Number.isSafeInteger(width * height) ||
          width * height > 64000000 ||
          (format === 'webp' && Math.max(width, height) > 16383) ||
          (format === 'avif' && Math.max(width, height) > 16384) ||
          (format === 'jpg' && Math.max(width, height) > 65500)
        )
          reject(400, '导出尺寸过大，请选择较低倍率或 PNG');
        const dir =
          platform === 'android'
            ? `drawable-${{ 1: 'mdpi', 1.5: 'hdpi', 2: 'xhdpi', 3: 'xxhdpi', 4: 'xxxhdpi' }[scale]}`
            : platform;
        const suffix = platform === 'android' || scale === 1 ? '' : `@${scale}x`;
        entries.push({ item, name: `${dir}/${base}${suffix}.${format}`, width, height });
      }
    }
    separateDuplicatePaths(entries);
    res.attachment('GameUI-V' + row.number + '-slices.zip');
    const zip = new Zip((error, data, last) => {
      if (error) {
        res.destroy(error);
        return;
      }
      res.write(data);
      if (last) res.end();
    });
    for (const { item, name, width, height } of entries) {
      if (res.destroyed) return;
      const entry = new ZipPassThrough(name);
      zip.add(entry);
      const contents = configured
        ? encodeSlice(c.file(item), width, height, format, compression)
        : fs.createReadStream(c.file(item));
      for await (const chunk of contents) {
        if (res.destroyed) return;
        entry.push(chunk);
      }
      entry.push(new Uint8Array(), true);
    }
    zip.end();
  });
  app.get('/api/releases/:id/assets/:aid/history', async (req, res) => {
    const { row, role } = c.readRelease(req, req.params.id);
    const item = itemFor(row, req.params.aid);
    const rows = s.all(c.select + 'WHERE r.doc=? ORDER BY r.number DESC', row.doc);
    const versions = new Map();
    for (const r of rows) {
      const items = JSON.parse(r.items);
      const i = items.find((i) => i.id === item.id);
      if (!i) continue;
      const previous = versions.get(i.version);
      if (previous && (i.kind !== 'slice' || previous.downloadRelease)) continue;
      // Reused slice bytes can have a published download even when the newest snapshot is a draft.
      let downloadRelease = null;
      if (i.kind === 'slice' && !i.hidden && canDownloadSlices(capabilities[role], r)) {
        await fillLegacyBoardFrames(s, items);
        if (deliverySlices(items).includes(i)) downloadRelease = r.id;
      }
      if (previous) {
        if (downloadRelease) {
          previous.downloadRelease = downloadRelease;
          previous.downloadable = true;
          previous.downloadPath = assetDownloadPath(i);
        }
        continue;
      }
      const v = s.one(
        'SELECT v.number,v.created,v.note,u.name author,u.removed AS authorRemoved FROM versions v JOIN users u ON u.id=v.author WHERE v.id=?',
        i.version
      );
      const cover =
        i.kind === 'archive' &&
        items.find(
          (b) =>
            b.kind === 'board' &&
            (i.coverBoard === undefined ? !i.documentId : b.key === i.coverBoard)
        );
      versions.set(i.version, {
        ...(cover && { cover: { id: cover.id, name: cover.name } }),
        ...v,
        release: r.id,
        releaseNumber: r.number,
        path: i.path,
        ...(i.kind === 'slice' && {
          downloadable: Boolean(downloadRelease),
          downloadRelease,
          downloadPath: assetDownloadPath(i)
        }),
        hidden: !!i.hidden,
        hasPreview: !['archive', 'source'].includes(i.kind) || !!i.hasPreview
      });
    }
    res.json([...versions.values()]);
  });
}
