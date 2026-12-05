import multer from 'multer';
import { runWorker } from './run-worker.js';
import { sourceName, matchExtension, storedExtensions } from './source-name.js';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { reject, text, digest } from './storage.js';
import { checkImportScope, outsideBoardMove, outsideBoards } from './import-scope.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 256 * 1024 * 1024, files: 2, fields: 8, fieldSize: 8192 },
  defParamCharset: 'utf8'
});
function safePath(input) {
  const name = text(input, '文件路径', 240);
  if (name.split('/').some((p) => !p || p === '.' || p === '..' || /[\\:*?"<>|\x00-\x1f]/.test(p)))
    reject(400, '切图路径无效');
  return name;
}
function deliveryDigest(parsed, source) {
  const boards = parsed.artboards.map(({ preview, slices, ...fields }) => ({
    ...fields,
    preview: digest(preview),
    slices: slices.map(({ bytes, ...slice }) => slice)
  }));
  return digest(
    JSON.stringify([parsed.document, parsed.scope, boards, source ? digest(source.buffer) : null])
  );
}
function importedItems(s, c, doc, parsed, source, prior, user, note) {
  const items = [],
    ids = new Set(),
    paths = new Set(),
    previous = prior ? JSON.parse(prior.items) : [],
    selectedBoards =
      prior && parsed.scope === 'selected' ? new Set(parsed.artboards.map((b) => b.id)) : null;
  if (selectedBoards) {
    const error = outsideBoardMove(previous, parsed.artboards, selectedBoards);
    if (error) reject(409, error);
  }
  function put(kind, key, bytes, fields) {
    const identity = kind + ':' + key;
    if (ids.has(identity)) reject(400, '同一文档中出现重复的 PS 图层 ID');
    ids.add(identity);
    items.push({ ...c.version(doc, kind, key, s.save(bytes), user, note), kind, key, ...fields });
  }
  for (const b of parsed.artboards) {
    put('board', b.id, b.preview, {
      name: b.name,
      path: 'previews/' + b.id + '.png',
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      layers: [...b.texts, ...b.layers]
    });
    for (const slice of b.slices) {
      const name = safePath(slice.path);
      if (paths.has(name.toLowerCase())) reject(400, '不同切图导出路径重复');
      paths.add(name.toLowerCase());
      put('slice', String(slice.layerId), slice.bytes, {
        name: slice.name,
        path: name,
        board: b.id,
        x: slice.x,
        y: slice.y,
        width: slice.width,
        height: slice.height
      });
    }
  }
  if (source) {
    const name = sourceName(source);
    put('source', 'source', source.buffer, {
      name,
      path: name,
      hasPreview: !!parsed.sourcePreview
    });
    if (parsed.sourcePreview)
      s.run(
        'INSERT OR IGNORE INTO source_previews VALUES(?,?)',
        items.at(-1).version,
        s.save(parsed.sourcePreview)
      );
  } else if (prior) {
    const old = previous.find((i) => i.kind === 'source');
    if (old) items.push(old);
  }
  if (selectedBoards) {
    for (const old of previous) {
      if (old.kind === 'source' || ids.has(old.kind + ':' + old.key)) continue;
      if (outsideBoards(old, selectedBoards)) {
        if (old.kind === 'slice' && paths.has(old.path.toLowerCase()))
          reject(409, '新切图路径与保留画板的切图重名');
        items.push(old);
      }
    }
  }
  if (prior) {
    const oldBoards = new Map(
      previous.filter((i) => i.kind === 'board' && i.packs).map((i) => [i.version, i.packs])
    );
    for (const item of items)
      if (item.kind === 'board' && oldBoards.has(item.version))
        item.packs = oldBoards.get(item.version);
  }
  return items;
}
export function installImports(app, s, c, access) {
  s.run(
    'CREATE TABLE IF NOT EXISTS source_previews(version INTEGER PRIMARY KEY REFERENCES versions,hash TEXT NOT NULL)'
  );
  s.run(
    'CREATE TABLE IF NOT EXISTS initial_imports(pid INTEGER,digest TEXT,doc INTEGER REFERENCES documents,release INTEGER REFERENCES releases,PRIMARY KEY(pid,digest))'
  );
  const canUpload = (req, res, next) => {
    access(req, req.params.pid, 'upload');
    next();
  };
  app.post(
    '/api/projects/:pid/import',
    canUpload,
    upload.fields([
      { name: 'archive', maxCount: 1 },
      { name: 'source', maxCount: 1 }
    ]),
    async (req, res) => {
      const { pid } = req.params,
        archive = req.files.archive?.[0],
        source = req.files.source?.[0],
        note = text(req.body.note, '版本说明', 1000);
      const raster = req.body.format === 'image';
      if (raster && !source) reject(400, '请选择独立设计稿或图片');
      if (!raster && !archive) reject(400, '请选择 PS 导出 ZIP 或文件夹');
      if (source) sourceName(source);
      const existing = req.body.doc ? c.document(req, req.body.doc, 'upload').doc : null;
      if (existing && existing.pid !== Number(pid)) reject(404, '目标文件不在当前项目');
      const base = existing ? c.checkBase(existing.id, req.body.base) : null;
      const previousSource =
        base && !source ? JSON.parse(base.items).find((i) => i.kind === 'source') : null;
      const metadataSource =
        source?.buffer ?? (previousSource ? fs.readFileSync(c.file(previousSource)) : undefined);
      let parsed;
      if (raster) {
        if (base && !JSON.parse(base.items).some((i) => i.kind === 'board' && i.key === 'image'))
          reject(400, '此文档使用 PS 交付包，请选择 ZIP 或文件夹');
        parsed = await runWorker('./standalone-worker.js', {
          source: source.buffer,
          name: sourceName(source)
        });
      } else
        parsed = await runWorker('./delivery-worker.js', {
          archive: archive.buffer,
          source: metadataSource
        });
      access(req, pid, 'upload');
      if (existing) c.checkBase(existing.id, req.body.base);
      if (!raster) {
        const review = checkImportScope(req, parsed, base, archive.buffer, source);
        if (review) return res.json({ review });
      } else if (req.body.intent || req.body.scope || req.body.reviewToken)
        reject(400, '独立设计文件无需选择画板范围');
      const fingerprint = existing ? null : deliveryDigest(parsed, source);
      const result = s.transaction(() => {
        access(req, pid, 'upload');
        if (!existing) {
          const match = s.one(
            'SELECT doc,release FROM initial_imports WHERE pid=? AND digest=?',
            pid,
            fingerprint
          );
          if (match) return { doc: match.doc, id: match.release, duplicate: true };
        }
        const doc =
          existing?.id ??
          s.insert('INSERT INTO documents(pid,name) VALUES(?,?)', pid, parsed.document);
        const prior = c.checkBase(doc, existing ? req.body.base : 0);
        const items = importedItems(s, c, doc, parsed, source, prior, req.user.id, note);
        const result = c.draft(doc, prior, items, req.user.id, note);
        if (!existing)
          s.run('INSERT INTO initial_imports VALUES(?,?,?,?)', pid, fingerprint, doc, result.id);
        return result;
      });
      res.json({ ...result, warnings: parsed.warnings });
    }
  );
  app.post(
    '/api/documents/:id/assets/:aid',
    (req, res, next) => {
      c.document(req, req.params.id, 'upload');
      next();
    },
    upload.single('file'),
    async (req, res) => {
      const doc = Number(req.params.id),
        prior = c.checkBase(doc, req.body.base),
        items = prior ? JSON.parse(prior.items) : [],
        index = items.findIndex((i) => i.id === Number(req.params.aid));
      if (index < 0) reject(404, '当前版本没有此素材');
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
          sourcePreview = (await runWorker('./source-worker.js', { source: req.file.buffer }))
            .preview;
          updated.hasPreview = !!sourcePreview;
        } else {
          const image = sharp(req.file.buffer, { limitInputPixels: 40000000, failOn: 'error' });
          const m = await image.metadata().catch(() => null);
          if (m?.format !== 'png' || m.width !== item.width || m.height !== item.height)
            reject(400, '独立替换须为相同尺寸的 PNG；尺寸调整请重新导入交付包');
          await image.stats();
        }
      } else if (item.kind === 'source') {
        const valid = storedExtensions(c.file(item));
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
        c.checkBase(doc, req.body.base);
        if (req.file)
          Object.assign(
            updated,
            c.version(doc, item.kind, item.key, s.save(req.file.buffer), req.user.id, note)
          );
        if (item.kind === 'board' && item.version !== updated.version) delete updated.packs;
        if (sourcePreview)
          s.run(
            'INSERT OR IGNORE INTO source_previews VALUES(?,?)',
            updated.version,
            s.save(sourcePreview)
          );
        items[index] = updated;
        return c.draft(doc, prior, items, req.user.id, note);
      });
      res.json(result);
    }
  );
}
