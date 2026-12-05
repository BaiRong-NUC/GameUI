import { capabilities } from '../identity/auth.js';
import { reject } from '../infra/storage.js';
import { canDeleteDesign } from './documents.js';

export function installDocumentList(app, s, c, access) {
  app.get('/api/projects/:pid/documents', (req, res) => {
    const { pid } = req.params;
    const role = access(req, pid);
    const canEdit = capabilities[role].includes('upload');
    const { q = '', sort } = req.query;
    if (typeof q !== 'string') reject(400, '搜索词无效');
    if (sort !== undefined && !['name', 'updated'].includes(sort)) reject(400, '排序方式无效');
    const order = sort === 'name' ? 'name COLLATE NOCASE,id' : 'id DESC';
    const docs = s.all(
      `SELECT * FROM documents WHERE pid=? AND (instr(lower(name),lower(?))>0 OR
       instr(lower(coalesce((SELECT g.name FROM document_groups g WHERE g.id=documents.groupId), '未分组')),lower(?))>0) ORDER BY ${order}`,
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
      visible.push({
        ...doc,
        canDelete: canDeleteDesign(role, req.user.id, doc.creatorId),
        updatedAt,
        releases
      });
    }
    if (sort === 'updated')
      visible.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || b.id - a.id);
    res.json(visible);
  });
}
