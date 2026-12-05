import { reject } from '../infra/storage.js';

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
