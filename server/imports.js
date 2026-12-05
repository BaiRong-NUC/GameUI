import multer from 'multer';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import fs from 'node:fs';
import sharp from 'sharp';
import { reject, text, digest } from './storage.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 256 * 1024 * 1024, files: 2, fields: 8, fieldSize: 8192 },
  defParamCharset: 'utf8'
});
function parse(archive, source) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL(archive ? './delivery-worker.js' : './source-worker.js', import.meta.url),
      {
        workerData: { archive, source },
        resourceLimits: { maxOldGenerationSizeMb: 512 }
      }
    );
    const timer = setTimeout(() => {
      worker.terminate();
      reject(Object.assign(Error('PS 交付解析超时'), { status: 400 }));
    }, 90000);
    worker.once('message', (result) => {
      clearTimeout(timer);
      result.error ? reject(Object.assign(Error(result.error), { status: 400 })) : resolve(result);
    });
    worker.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    worker.once('exit', (code) => {
      clearTimeout(timer);
      if (code) reject(Object.assign(Error('PS 解析进程退出'), { status: 400 }));
    });
  });
}
function sourceName(file) {
  const psd = file.buffer.toString('ascii', 0, 4) === '8BPS';
  if (!(psd ? /\.ps[db]$/i : /\.(png|jpe?g)$/i).test(file.originalname))
    reject(400, '源稿须为 PSD、PSB、PNG 或 JPEG');
  return path.basename(file.originalname);
}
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
    paths = new Set();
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
    const old = JSON.parse(prior.items).find((i) => i.kind === 'source');
    if (old) items.push(old);
  }
  if (prior && parsed.scope === 'selected') {
    const selectedBoards = new Set(parsed.artboards.map((board) => board.id));
    for (const old of JSON.parse(prior.items)) {
      if (old.kind === 'source' || ids.has(old.kind + ':' + old.key)) continue;
      if (!selectedBoards.has(old.kind === 'board' ? old.key : old.board)) {
        if (old.kind === 'slice' && paths.has(old.path.toLowerCase()))
          reject(409, '新切图路径与保留画板的切图重名');
        items.push(old);
      }
    }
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
      if (raster && !source) reject(400, '请选择 PNG 或 JPEG 源图');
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
        const image = sharp(source.buffer, { limitInputPixels: 40000000 });
        const metadata = await image.metadata().catch(() => null);
        if (!['png', 'jpeg'].includes(metadata?.format))
          reject(400, '源图须为可读取的 PNG 或 JPEG');
        const { data: preview, info } = await image
          .rotate()
          .png()
          .toBuffer({ resolveWithObject: true });
        const name = sourceName(source);
        parsed = {
          document: name,
          scope: 'full',
          warnings: [],
          sourcePreview: await sharp(preview)
            .resize({ width: 1680, height: 1680, fit: 'inside', withoutEnlargement: true })
            .webp({ lossless: true })
            .toBuffer(),
          artboards: [
            {
              id: 'image',
              name,
              x: 0,
              y: 0,
              width: info.width,
              height: info.height,
              preview,
              slices: [],
              texts: [],
              layers: []
            }
          ]
        };
      } else parsed = await parse(archive.buffer, metadataSource);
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
      if (req.body.path) updated.path = safePath(req.body.path);
      if (
        items.some(
          (i) =>
            i.id !== item.id &&
            i.kind === item.kind &&
            i.path.toLowerCase() === updated.path.toLowerCase()
        )
      )
        reject(409, '同类素材中已存在此路径');
      let sourcePreview;
      if (req.file) {
        if (item.kind === 'source') {
          sourceName(req.file);
          sourcePreview = (await parse(null, req.file.buffer)).preview;
          updated.hasPreview = !!sourcePreview;
        } else {
          const image = sharp(req.file.buffer, { limitInputPixels: 40000000, failOn: 'error' });
          const m = await image.metadata().catch(() => null);
          if (m?.format !== 'png' || m.width !== item.width || m.height !== item.height)
            reject(400, '独立替换须为相同尺寸的 PNG；尺寸调整请重新导入交付包');
          await image.stats();
        }
      }
      const result = s.transaction(() => {
        c.document(req, doc, 'upload');
        c.checkBase(doc, req.body.base);
        if (req.file)
          Object.assign(
            updated,
            c.version(doc, item.kind, item.key, s.save(req.file.buffer), req.user.id, note)
          );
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
