import { capabilities } from '../identity/auth.js';
import { reject } from '../infra/storage.js';
import { canManageDesign, canEditDocument, documentSelect } from './documents.js';

import { groupTree } from './groups.js';

export function installDocumentList(app, s, c, access) {
  s.run(`CREATE TABLE IF NOT EXISTS board_positions (
    asset INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE, x INTEGER NOT NULL, y INTEGER NOT NULL)`);
  const canArrange = (role, uid, doc) => role === 'owner' || uid === doc.groupCreatorId;
  app.put('/api/releases/:id/boards/:bid/position', (req, res) => {
    const release = c.release(req, req.params.id);
    const { doc, role } = c.document(req, release.doc);
    if (!canArrange(role, req.user.id, doc)) reject(403, '仅分组创建人和管理员可以移动画板');
    const board = release.items.find((b) => b.kind === 'board' && b.id === Number(req.params.bid));
    if (!board) reject(404, '画板不存在');
    const { x, y } = req.body;
    if (![x, y].every((v) => Number.isSafeInteger(v) && Math.abs(v) <= 10000000))
      reject(400, '画板位置无效');
    s.run(
      'INSERT INTO board_positions(asset,x,y) VALUES(?,?,?) ON CONFLICT(asset) DO UPDATE SET x=excluded.x,y=excluded.y',
      board.id,
      x,
      y
    );
    res.json({ x, y });
  });
  app.get('/api/projects/:pid/documents', (req, res) => {
    const { pid } = req.params;
    const role = access(req, pid);
    const canEdit = capabilities[role].includes('upload');
    const { q = '', sort } = req.query;
    if (typeof q !== 'string') reject(400, '搜索词无效');
    if (sort !== undefined && !['name', 'updated'].includes(sort)) reject(400, '排序方式无效');
    const order = sort === 'name' ? 'd.name COLLATE NOCASE,d.id' : 'd.id DESC';
    const docs = s.all(
      `${groupTree}, project_files AS (
         SELECT f.*, CASE WHEN f.creatorId IS NOT NULL THEN
           row_number() OVER (PARTITION BY f.creatorId ORDER BY f.id) END AS creatorPosition
         FROM (${documentSelect} WHERE d.pid=?) f
       ) SELECT d.* FROM project_files d LEFT JOIN tree t ON t.id=d.groupId WHERE (instr(lower(d.name),lower(?))>0 OR
       instr(lower(coalesce(t.path,'未分组')),lower(?))>0) ORDER BY ${order}`,
      pid,
      pid,
      q.trim(),
      q.trim()
    );
    const visible = [];
    for (const doc of docs) {
      const releases = s
        .all(
          c.select +
            `WHERE r.doc=? ${canEdit ? '' : 'AND r.confirmed IS NOT NULL'} ORDER BY r.number DESC`,
          doc.id
        )
        .map(c.describe);
      if (!canEdit && !releases.length) continue;
      let updatedAt = null;
      for (const release of releases) {
        const time = release.confirmed > release.created ? release.confirmed : release.created;
        if (!updatedAt || time > updatedAt) updatedAt = time;
      }
      const writable = canEditDocument(role, req.user.id, doc);
      visible.push({
        ...doc,
        ...(req.query.canvas === '1' && {
          canArrange: canArrange(role, req.user.id, doc),
          boards: releases.length
            ? s.all(
                `SELECT json_extract(b.value,'$.id') AS id,
            json_extract(b.value,'$.name') AS name, json_extract(b.value,'$.width') AS width,
            json_extract(b.value,'$.height') AS height, json_extract(b.value,'$.x') AS originX,
            json_extract(b.value,'$.y') AS originY, (SELECT json_extract(a.value,'$.documentId')
              FROM json_each(r.items) a WHERE json_extract(a.value,'$.kind')='archive' LIMIT 1) AS sourceDocument,
            p.x,p.y FROM releases r,json_each(r.items) b
            LEFT JOIN board_positions p ON p.asset=json_extract(b.value,'$.id')
            WHERE r.id=? AND json_extract(b.value,'$.kind')='board'`,
                releases[0].id
              )
            : []
        }),
        canEdit: writable,
        canDelete: writable && canManageDesign(role, req.user.id, doc.creatorId),
        updatedAt,
        releases
      });
    }
    if (sort === 'updated')
      visible.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || b.id - a.id);
    res.json(visible);
  });
}
