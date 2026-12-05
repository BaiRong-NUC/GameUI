import { upload } from '../imports/upload.js';
import { sourceName, matchExtension, storedExtensions } from '../imports/source-name.js';
import { runWorker } from '../infra/run-worker.js';
import { reject, text } from '../infra/storage.js';
import { safePath } from './asset-path.js';
import path from 'node:path';
import sharp from 'sharp';
import { collect } from '../releases/release-removal.js';

export function installAssetUpdates(app, s, c) {
  app.post(
    '/api/documents/:id/assets/:aid',
    (req, res, next) => {
      c.document(req, req.params.id, 'upload');
      next();
    },
    upload.single('file'),
    async (req, res) => {
      const doc = Number(req.params.id),
        prior = c.editingBase(doc, req.body.base, req.body.head, req.body.revision),
        items = prior ? JSON.parse(prior.items) : [],
        index = items.findIndex((i) => i.id === Number(req.params.aid));
      if (index < 0) reject(404, '当前版本没有此素材');
      c.requireNoDraft(doc);
      const item = items[index],
        note = text(req.body.note, '版本说明', 1000),
        updated = { ...item };
      if (req.body.name) updated.name = text(req.body.name, '素材名称');
      if (req.body.path !== undefined) updated.path = safePath(req.body.path);
      let sourcePreview;
      if (req.file) {
        if (item.kind === 'source') {
          const filename = sourceName(req.file);
          updated.name = matchExtension(updated.name, filename);
          updated.path = matchExtension(updated.path, filename);
          sourcePreview = (
            await runWorker(new URL('../imports/source-worker.js', import.meta.url), {
              source: req.file.buffer
            })
          ).preview;
          updated.hasPreview = !!sourcePreview;
        } else {
          const image = sharp(req.file.buffer, { limitInputPixels: 40000000, failOn: 'error' });
          const m = await image.metadata().catch(() => null);
          if (m?.format !== 'png' || m.width !== item.width || m.height !== item.height)
            reject(400, '独立替换须为相同尺寸的 PNG；尺寸调整请重新导入交付包');
          await image.stats();
        }
      } else if (item.kind === 'source') {
        const info = s.sources.info(c.hash(item));
        const valid = info ? [info.extension] : storedExtensions(c.file(item));
        if (!valid.length) reject(400, '当前源稿格式无法识别，请选择可读取的替换文件');
        if (!valid.includes(path.posix.extname(updated.path).toLowerCase()))
          reject(400, `交付路径的扩展名须与当前源稿一致，请使用 ${valid.join(' 或 ')}`);
      }
      if (
        items.some(
          (i) =>
            i.id !== item.id &&
            i.kind === item.kind &&
            i.path.toLowerCase() === updated.path.toLowerCase()
        )
      )
        reject(409, '同类素材中已存在此路径');
      const result = s.transaction(() => {
        c.document(req, doc, 'upload');
        c.editingBase(doc, req.body.base, req.body.head, req.body.revision);
        c.requireNoDraft(doc);
        if (req.file) {
          const hash =
            item.kind === 'source'
              ? s.sources.save(req.file.buffer, item.version)
              : s.save(req.file.buffer);
          if (hash !== c.hash(item))
            Object.assign(updated, c.version(doc, item.kind, item.key, hash, req.user.id, note));
        }
        if (item.kind === 'board' && item.version !== updated.version) delete updated.packs;
        if (sourcePreview)
          s.run(
            'INSERT OR IGNORE INTO source_previews VALUES(?,?)',
            updated.version,
            s.save(sourcePreview)
          );
        if (JSON.stringify(item) === JSON.stringify(updated))
          return { doc, id: prior.id, number: prior.number, duplicate: true };
        items[index] = updated;
        return c.draft(
          doc,
          prior,
          items,
          req.user.id,
          note,
          req.body.head && Number(req.body.head) !== prior.id ? prior.number : null
        );
      });
      if (item.kind === 'source' && req.file) collect(s);
      res.json(result);
    }
  );
}
