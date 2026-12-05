import { capabilities } from '../identity/auth.js';
import { reject } from '../infra/storage.js';
import { canManageDesign, canEditDocument, documentSelect } from './documents.js';

import { groupTree } from './groups.js';

export function installDocumentList(app, s, c, access) {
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
