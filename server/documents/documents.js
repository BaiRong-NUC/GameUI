import { reject } from '../infra/storage.js';

export function createDocument(s, pid, name, groupId, creatorId) {
  const { lastNumber } = s.one(
    `INSERT INTO document_creator_counters(pid,uid,lastNumber) VALUES(?,?,1)
     ON CONFLICT(pid,uid) DO UPDATE SET lastNumber=lastNumber+1 RETURNING lastNumber`,
    pid,
    creatorId
  );
  return s.insert(
    'INSERT INTO documents(id,pid,name,groupId,creatorId,creatorNumber) VALUES(?,?,?,?,?,?)',
    s.nextNumber('documents', s.one('SELECT max(id) AS n FROM documents').n),
    pid,
    name,
    groupId,
    creatorId,
    lastNumber
  );
}

export function canManageDesign(role, userId, creatorId) {
  return role === 'owner' || (role === 'designer' && userId === creatorId);
}

export const documentSelect = `SELECT d.*,g.creatorId AS groupCreatorId,u.name AS creatorName,u.removed AS creatorRemoved FROM documents d
  LEFT JOIN users u ON u.id=d.creatorId
  LEFT JOIN document_groups g ON g.id=d.groupId`;

export function canEditDocument(role, userId, doc) {
  return canManageDesign(role, userId, doc.groupId === null ? doc.creatorId : doc.groupCreatorId);
}

export function documentAccess(s, access) {
  return function document(req, id, action) {
    const doc = s.one(documentSelect + ' WHERE d.id=?', id);
    if (!doc) reject(404, '设计文件不存在');
    const role = access(req, doc.pid, action);
    if ((action === 'upload' || action === 'confirm') && !canEditDocument(role, req.user.id, doc))
      reject(403, '只有管理员或所属分组的创建人可以修改，未分组文件由文件创建人修改');
    return { doc, role };
  };
}
