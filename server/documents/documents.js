import { reject } from '../infra/storage.js';

export function documentAccess(s, access) {
  return function document(req, id, action) {
    const doc = s.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) reject(404, '设计文件不存在');
    const role = access(req, doc.pid, action);
    return { doc, role };
  };
}
