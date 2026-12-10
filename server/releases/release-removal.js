import { canManageDesign } from '../documents/documents.js';
import { capabilities } from '../identity/auth.js';
import fs from 'node:fs';
import { digest, reject } from '../infra/storage.js';

function impact(s, c, req) {
  const { row, doc, role } = c.managedRelease(req, req.params.id, '删除');
  const history = s.all(
    `SELECT r.id,r.number,r.displayName,r.confirmed,r.parentNumber,r.created,u.name authorName,u.removed authorRemoved
     FROM releases r JOIN users u ON u.id=r.author WHERE r.doc=? ORDER BY number`,
    doc.id
  );
  const branches = history.filter((r) => r.confirmed || capabilities[role].includes('upload'));
  const others = branches.filter((r) => r.id !== row.id);
  const previous = others.findLast((r) => r.number < row.number && r.confirmed);
  const affected = [];
  if (row.confirmed) {
    for (const later of others.filter((r) => r.number > row.number)) {
      affected.push(later.number);
      if (later.confirmed) break;
    }
  }
  const comments = s.one(
    'SELECT count(*) AS n,max(id) AS newest FROM comments WHERE release=?',
    row.id
  );
  const review = {
    id: row.id,
    number: row.number,
    displayName: row.displayName,
    doc: doc.id,
    file: doc.name,
    confirmed: !!row.confirmed,
    comments: comments.n,
    latestAfter: others.at(-1)?.number ?? null,
    branches,
    children: others.filter((r) => r.parentNumber === row.number).map((r) => r.number),
    comparisonBaseAfter: previous?.number ?? null,
    affected
  };
  return {
    row,
    review,
    token: digest(JSON.stringify([review, history, comments.newest, row.revision]))
  };
}

// Only resources mentioned by the deleted snapshot are candidates. JSON snapshots can
// share a version or pack across releases. Check all remaining snapshots before retiring either.
export function retireResources(s, items) {
  const snapshot = JSON.stringify(items);
  const versions = s.all(
    `SELECT v.*,p.hash preview FROM versions v
    LEFT JOIN source_previews p ON p.version=v.id WHERE v.id IN (
      SELECT i.value->>'version' FROM json_each(?) i EXCEPT
      SELECT i.value->>'version' FROM releases r,json_each(r.items) i)`,
    snapshot
  );
  const packs = s.all(
    `SELECT * FROM board_packs WHERE id IN (
    SELECT p.value->>'id' FROM json_each(?) i,json_each(i.value,'$.packs') p EXCEPT
    SELECT p.value->>'id' FROM releases r,json_each(r.items) i,json_each(i.value,'$.packs') p)`,
    snapshot
  );
  const queue = (hash) =>
    s.run('INSERT OR IGNORE INTO pending_blob_removals(hash) VALUES(?)', hash);
  for (const v of versions) {
    queue(v.hash);
    if (v.preview) queue(v.preview);
    s.retireNumber('versions', v.id);
    s.retireNumber(`asset:${v.asset}`, v.number);
    s.run('DELETE FROM source_previews WHERE version=?', v.id);
    s.run('DELETE FROM versions WHERE id=?', v.id);
    s.run(
      'DELETE FROM source_manifests WHERE hash=? AND NOT EXISTS (SELECT 1 FROM versions WHERE hash=?)',
      v.hash,
      v.hash
    );
  }
  for (const pack of packs) {
    for (const file of JSON.parse(pack.files)) queue(file.hash);
    s.retireNumber('packs', pack.id);
    s.run('DELETE FROM board_packs WHERE id=?', pack.id);
  }
}

export function collect(s) {
  try {
    if (!s.one('SELECT 1 FROM pending_blob_removals LIMIT 1')) return false;
    // A separate post-commit writer transaction excludes every s.save() producer while
    // checking references and unlinking. A crash leaves the queue safe to replay.
    return s.transaction(() => {
      s.run(`DELETE FROM pending_blob_removals WHERE hash IN (
        SELECT v.hash FROM versions v JOIN assets a ON a.id=v.asset
          WHERE a.kind<>'source' OR NOT EXISTS (SELECT 1 FROM source_manifests m WHERE m.hash=v.hash)
        UNION ALL SELECT hash FROM source_previews UNION ALL
        SELECT f.value->>'hash' FROM board_packs b,json_each(b.files) f)`);
      let pending = false;
      for (const { hash } of s.all('SELECT hash FROM pending_blob_removals')) {
        try {
          fs.unlinkSync(s.blob(hash));
        } catch (err) {
          if (err.code !== 'ENOENT') {
            pending = true;
            continue;
          }
        }
        s.run('DELETE FROM pending_blob_removals WHERE hash=?', hash);
      }
      return pending;
    });
  } catch (err) {
    console.error('交付文件回收等待重试', err);
    return true;
  }
}

function removeRelease(s, row) {
  s.retireNumber('releases', row.id);
  s.run('DELETE FROM comments WHERE release=?', row.id);
  s.run('DELETE FROM initial_imports WHERE release=?', row.id);
  s.run('DELETE FROM releases WHERE id=?', row.id);
  retireResources(s, row.items);
}

export function removeDocument(s, id) {
  for (const row of s.all('SELECT id,items FROM releases WHERE doc=?', id))
    removeRelease(s, { id: row.id, items: JSON.parse(row.items) });
  const lastAsset = s.one('SELECT max(id) AS n FROM assets WHERE doc=?', id).n;
  if (lastAsset != null) s.retireNumber('assets', lastAsset);
  s.run('DELETE FROM assets WHERE doc=?', id);
  s.retireNumber('documents', id);
  s.run('DELETE FROM documents WHERE id=?', id);
}

export function installReleaseRemoval(app, s, c) {
  s.run('CREATE TABLE IF NOT EXISTS pending_blob_removals(hash TEXT PRIMARY KEY)');
  collect(s);
  function documentImpact(req) {
    const { doc, role } = c.document(req, req.params.did, 'upload');
    if (!canManageDesign(role, req.user.id, doc.creatorId))
      reject(403, '只有管理员或创建设计文件的美术可以删除');
    const releases = s.all(
      'SELECT id,number,confirmed,revision FROM releases WHERE doc=? ORDER BY number',
      doc.id
    );
    const comments = s.one(
      `SELECT count(*) AS n,max(c.id) AS last FROM comments c
      JOIN releases r ON r.id=c.release WHERE r.doc=?`,
      doc.id
    );
    return {
      id: doc.id,
      name: doc.name,
      versions: releases.length,
      comments: comments.n,
      token: digest(JSON.stringify([doc, releases, comments]))
    };
  }
  app.get('/api/documents/:did/removal', (req, res) =>
    res.json(s.transaction(() => documentImpact(req)))
  );
  app.delete('/api/documents/:did', (req, res) => {
    s.transaction(() => {
      const review = documentImpact(req);
      if (req.body?.token !== review.token) reject(409, '文件已变化，请重新核对删除范围');
      removeDocument(s, review.id);
    });
    res.json({ ok: true, cleanupPending: collect(s) });
  });
  app.get('/api/releases/:id/removal', (req, res) => {
    const { review, token } = s.transaction(() => impact(s, c, req));
    res.json({ ...review, token });
  });
  app.delete('/api/releases/:id', (req, res) => {
    s.transaction(() => {
      const { row, token } = impact(s, c, req);
      if (!req.body?.token || req.body.token !== token)
        reject(409, '删除影响已变化，请重新核对后确认');
      s.run(
        'UPDATE releases SET parentNumber=0 WHERE doc=? AND parentNumber=?',
        row.doc,
        row.number
      );
      removeRelease(s, row);
    });
    res.json({ ok: true, cleanupPending: collect(s) });
  });
}
