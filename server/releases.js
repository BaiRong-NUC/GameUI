import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { Zip, ZipPassThrough } from 'fflate';
import { capabilities } from './auth.js';
import { differences } from './catalog.js';
import { matchExtension, storedExtensions } from './source-name.js';
import { reject, text } from './storage.js';

export function installReleases(app, s, c, access) {
  const previousConfirmed = (row) =>
    s.one(
      'SELECT id,number,items FROM releases WHERE doc=? AND number<? AND confirmed IS NOT NULL ORDER BY number DESC LIMIT 1',
      row.doc,
      row.number
    );
  app.get('/api/projects/:pid/documents', (req, res) => {
    const role = access(req, req.params.pid),
      canEdit = capabilities[role].includes('upload');
    const docs = s.all('SELECT * FROM documents WHERE pid=? ORDER BY id DESC', req.params.pid);
    res.json(
      docs
        .map((doc) => ({
          ...doc,
          releases: s
            .all(
              c.select +
                `WHERE r.doc=? ${canEdit ? '' : 'AND r.confirmed IS NOT NULL'} ORDER BY r.number DESC`,
              doc.id
            )
            .map(c.describe)
        }))
        .filter((doc) => canEdit || doc.releases.length)
    );
  });
  app.get('/api/releases/:id', (req, res) => {
    const row = c.release(req, req.params.id);
    const prior = previousConfirmed(row);
    res.json({
      ...row,
      comparisonBase: prior ? { id: prior.id, number: prior.number } : null,
      summary: differences(prior ? JSON.parse(prior.items) : [], row.items)
    });
  });
  app.post('/api/releases/:id/confirm', (req, res) => {
    s.transaction(() => {
      const row = c.release(req, req.params.id, 'confirm');
      if (row.confirmed) return;
      if (c.latest(row.doc).id !== row.id) reject(409, '请确认最新草稿');
      const expected =
        req.body?.comparisonBase === undefined
          ? s.one('SELECT base FROM draft_comparison_bases WHERE release=?', row.id)?.base
          : req.body.comparisonBase;
      if (expected !== (previousConfirmed(row)?.id ?? null))
        reject(409, '比较底本已变化，请刷新页面并重新核对后确认交付');
      s.run(
        'UPDATE releases SET confirmed=?,confirmer=? WHERE id=?',
        new Date().toISOString(),
        req.user.id,
        row.id
      );
      s.run('DELETE FROM draft_comparison_bases WHERE release=?', row.id);
    });
    res.json({ ok: true });
  });
  const itemFor = (row, id) => {
    const item = row.items.find((i) => i.id === Number(id));
    if (!item) reject(404, '当前交付中没有此素材');
    return item;
  };
  app.get('/api/releases/:id/assets/:aid/preview', async (req, res) => {
    const item = itemFor(c.release(req, req.params.id), req.params.aid);
    if (item.kind === 'source') {
      const preview = s.one('SELECT hash FROM source_previews WHERE version=?', item.version);
      if (!preview) reject(404, '该源稿没有可读取的合成预览');
      return res.type('webp').sendFile(s.blob(preview.hash), { dotfiles: 'allow' });
    }
    const buffer = await sharp(c.file(item))
      .resize({ width: 1680, height: 1680, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 86 })
      .toBuffer();
    res.type('webp').send(buffer);
  });
  app.get('/api/releases/:id/assets/:aid/file', (req, res) => {
    const row = c.release(req, req.params.id),
      item = itemFor(row, req.params.aid);
    c.document(req, row.doc, item.kind === 'slice' ? 'slice' : 'source');
    const file = c.file(item);
    let name = path.basename(item.path);
    if (item.kind === 'source') {
      const [ext] = storedExtensions(file);
      if (ext) name = matchExtension(name, 'source' + ext);
    }
    res.download(file, name, { dotfiles: 'allow' });
  });
  app.get('/api/releases/:id/slices.zip', async (req, res) => {
    const row = c.release(req, req.params.id, 'slice');
    let slices = row.items.filter((i) => i.kind === 'slice');
    if (req.query.ids) {
      const ids = String(req.query.ids).split(',').map(Number);
      slices = slices.filter((i) => ids.includes(i.id));
      if (!slices.length || slices.length !== new Set(ids).size)
        reject(400, '请选择当前版本的切图');
    }
    if (!slices.length) reject(404, '当前交付没有切图');
    res.attachment('GameUI-V' + row.number + '-slices.zip');
    const zip = new Zip((error, data, last) => {
      if (error) {
        res.destroy(error);
        return;
      }
      res.write(data);
      if (last) res.end();
    });
    for (const item of slices) {
      const entry = new ZipPassThrough(item.path);
      zip.add(entry);
      for await (const chunk of fs.createReadStream(c.file(item))) {
        if (res.destroyed) return;
        entry.push(chunk);
      }
      entry.push(new Uint8Array(), true);
    }
    zip.end();
  });
  app.get('/api/releases/:id/assets/:aid/history', (req, res) => {
    const row = c.release(req, req.params.id),
      item = itemFor(row, req.params.aid),
      { role } = c.document(req, row.doc);
    const rows = s.all(
      c.select +
        `WHERE r.doc=? ${capabilities[role].includes('upload') ? '' : 'AND r.confirmed IS NOT NULL'} ORDER BY r.number DESC`,
      row.doc
    );
    const history = [];
    const seen = new Set();
    for (const r of rows) {
      const i = JSON.parse(r.items).find((i) => i.id === item.id);
      if (!i || seen.has(i.version)) continue;
      seen.add(i.version);
      const v = s.one(
        'SELECT v.number,v.created,v.note,u.name author FROM versions v JOIN users u ON u.id=v.author WHERE v.id=?',
        i.version
      );
      history.push({ ...v, release: r.id, releaseNumber: r.number, path: i.path });
    }
    res.json(history);
  });
  const canDeleteComment = (user, comment) => Boolean(user.admin) || user.id === comment.uid;
  app.get('/api/releases/:id/comments', (req, res) => {
    const row = c.release(req, req.params.id);
    const comments = s.all(
      'SELECT c.*,u.name author FROM comments c JOIN users u ON u.id=c.uid WHERE release=? ORDER BY c.id',
      row.id
    );
    res.json(
      comments.map((comment) => ({ ...comment, canDelete: canDeleteComment(req.user, comment) }))
    );
  });
  app.delete('/api/releases/:id/comments/:commentId', (req, res) => {
    s.transaction(() => {
      const row = c.release(req, req.params.id);
      const comment = s.one(
        'SELECT uid FROM comments WHERE release=? AND id=?',
        row.id,
        req.params.commentId
      );
      if (!comment) reject(404, '当前交付中没有此评论');
      if (!canDeleteComment(req.user, comment)) reject(403, '当前账号没有删除此评论的权限');
      s.run('DELETE FROM comments WHERE release=? AND id=?', row.id, req.params.commentId);
    });
    res.json({ ok: true });
  });
  app.post('/api/releases/:id/comments', (req, res) => {
    const row = c.release(req, req.params.id, 'comment'),
      board = itemFor(row, req.body.board);
    if (board.kind !== 'board') reject(400, '请选择画板');
    const { x, y, w = 0, h = 0 } = req.body;
    if (
      ![x, y, w, h].every(Number.isFinite) ||
      Math.min(x, y, w, h) < 0 ||
      x + w > board.width ||
      y + h > board.height
    )
      reject(400, '标注超出画板');
    const id = s.insert(
      'INSERT INTO comments(release,board,uid,body,x,y,w,h,created) VALUES(?,?,?,?,?,?,?,?,?)',
      row.id,
      board.id,
      req.user.id,
      text(req.body.body, '标注内容', 1500),
      x,
      y,
      w,
      h,
      new Date().toISOString()
    );
    res.status(201).json({ id });
  });
}
