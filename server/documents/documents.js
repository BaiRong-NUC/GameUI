import { capabilities } from '../identity/auth.js';
import { reject } from '../infra/storage.js';

export function documentAccess(s, access) {
  return function document(req, id, action) {
    const doc = s.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) reject(404, '设计文件不存在');
    const role = access(req, doc.pid, action);
    return { doc, role };
  };
}

export function installDocuments(app, s, c, access) {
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
}
