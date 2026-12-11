import { reject, text } from '../infra/storage.js';
import { canManageDesign, documentAccess } from './documents.js';

export const groupTree = `WITH RECURSIVE tree(id,rootCreator,path) AS (
  SELECT id,creatorId,name FROM document_groups WHERE pid=? AND parentId IS NULL
  UNION ALL SELECT g.id,t.rootCreator,t.path || ' / ' || g.name FROM document_groups g JOIN tree t ON g.parentId=t.id
)`;

function groupName(s, pid, value, parentId, id = 0) {
  const name = text(value, '分组名称');
  if (
    s.one(
      'SELECT id FROM document_groups WHERE pid=? AND parentId IS ? AND name=? AND id<>?',
      pid,
      parentId,
      name,
      id
    )
  )
    reject(409, '同一目录下已有同名分组');
  return name;
}

function createGroup(s, pid, name, creatorId, parentId = null) {
  if (parentId !== null) {
    if (!Number.isSafeInteger(parentId) || parentId < 1) reject(400, '父分组无效');
    const parent = s.one(groupTree + ' SELECT rootCreator FROM tree WHERE id=?', pid, parentId);
    if (!parent) reject(404, '本项目没有此父分组');
    if (parent.rootCreator !== creatorId) reject(403, '只有顶层分组创建人可以新建子分组');
  }
  return s.insert(
    'INSERT INTO document_groups(pid,name,creatorId,parentId) VALUES(?,?,?,?)',
    pid,
    groupName(s, pid, name, parentId),
    creatorId,
    parentId
  );
}

function writableGroup(s, pid, id, role, userId) {
  const group = s.one('SELECT * FROM document_groups WHERE pid=? AND id=?', pid, id);
  if (!group) reject(404, '本项目没有此分组');
  if (!canManageDesign(role, userId, group.creatorId))
    reject(403, '只有管理员或分组创建人可以修改此分组');
  return group;
}

export function importGroup(s, pid, { groupId, groupName }, creatorId, role) {
  if (groupId && groupName) reject(400, '请选择一个目标分组');
  if (groupName !== undefined) return createGroup(s, pid, groupName, creatorId);
  if (!groupId) return null;
  return writableGroup(s, pid, groupId, role, creatorId).id;
}

export function checkPluginDestination(s, pid, options, userId, doc) {
  const groupId = options.groupId === undefined ? (doc?.groupId ?? null) : Number(options.groupId);
  if (
    groupId !== null &&
    !s.one(
      'SELECT id FROM document_groups WHERE pid=? AND id=? AND creatorId=?',
      pid,
      groupId,
      userId
    )
  )
    reject(403, '只能投递到自己创建的分组');
  if (options.groupName !== undefined) reject(400, '请先创建并选择目标分组');
  if (doc && doc.groupId !== groupId) reject(409, '文件所在分组已变化，请刷新后重新选择');
  if (doc && groupId === null && doc.creatorId !== userId) reject(403, '请选择自己的未分组文件');
  if (
    !doc &&
    !options.layerKey &&
    options.documentName &&
    s.one(
      `SELECT id FROM documents WHERE pid=? AND groupId IS ? AND name=? COLLATE NOCASE
     AND (groupId IS NOT NULL OR creatorId=?)`,
      pid,
      groupId,
      options.documentName,
      userId
    )
  )
    reject(409, '分组内已有同名文件，请刷新并选择已有文件');
}

export function installDocumentGroups(app, s, access) {
  const base = '/api/projects/:pid/groups';
  const recent = '/api/projects/:pid/recent-folder';
  s.run(`CREATE TABLE IF NOT EXISTS recent_folders (
    pid INTEGER REFERENCES projects ON DELETE CASCADE, uid INTEGER REFERENCES users ON DELETE CASCADE,
    groupId INTEGER REFERENCES document_groups ON DELETE CASCADE, PRIMARY KEY(pid,uid))`);
  app.get(recent, (req, res) => {
    access(req, req.params.pid);
    const row = s.one(
      'SELECT groupId FROM recent_folders WHERE pid=? AND uid=?',
      req.params.pid,
      req.user.id
    );
    const uploads = row
      ? []
      : s
          .all(
            `WITH activity AS (
              SELECT a.id,u.uploadedAt AS time FROM board_upload_activity u JOIN assets a ON a.id=u.asset
                JOIN documents d ON d.id=a.doc WHERE d.pid=? AND u.uid=?
              UNION ALL
              SELECT a.id,v.created FROM assets a JOIN documents d ON d.id=a.doc
                JOIN versions v ON v.asset=a.id WHERE d.pid=? AND a.kind='board' AND v.author=?
            ) SELECT id FROM activity GROUP BY id ORDER BY max(time) DESC,id DESC`,
            req.params.pid,
            req.user.id,
            req.params.pid,
            req.user.id
          )
          .map((entry) => entry.id);
    res.json({ folder: row ? String(row.groupId ?? 'none') : null, uploads });
  });
  app.put(recent, (req, res) => {
    const pid = req.params.pid;
    access(req, pid);
    const id = req.body.groupId;
    if (
      id !== null &&
      (!Number.isSafeInteger(id) ||
        !s.one('SELECT id FROM document_groups WHERE id=? AND pid=?', id, pid))
    )
      reject(404, '文件夹已不可访问');
    s.run(
      `INSERT INTO recent_folders(pid,uid,groupId) VALUES(?,?,?) ON CONFLICT(pid,uid) DO UPDATE SET groupId=excluded.groupId`,
      pid,
      req.user.id,
      id
    );
    res.json({});
  });
  const document = documentAccess(s, access);
  function editableGroup(req) {
    const { pid, gid } = req.params;
    const role = access(req, pid, 'upload');
    const group = writableGroup(s, pid, gid, role, req.user.id);
    if (req.get('Authorization') && group.creatorId !== req.user.id)
      reject(403, '插件只能管理自己创建的分组');
    return group;
  }
  app.get(base, (req, res) => {
    const { pid } = req.params;
    const role = access(req, pid);
    res.json(
      s
        .all(
          groupTree +
            ' SELECT g.*,t.path,t.rootCreator,u.name AS creatorName,u.removed AS creatorRemoved FROM tree t JOIN document_groups g ON g.id=t.id LEFT JOIN users u ON u.id=g.creatorId ORDER BY g.name,g.id',
          pid
        )
        .filter((g) => !req.get('Authorization') || g.creatorId === req.user.id)
        .map(({ rootCreator, ...g }) => ({
          ...g,
          canCreateChild: ['designer', 'owner'].includes(role) && rootCreator === req.user.id,
          canDelete: canManageDesign(role, req.user.id, g.creatorId)
        }))
    );
  });
  app.post(base, (req, res) => {
    const { pid } = req.params;
    const row = s.transaction(() => {
      const role = access(req, pid, 'upload');
      const id = createGroup(s, pid, req.body?.name, req.user.id, req.body?.parentId);
      return writableGroup(s, pid, id, role, req.user.id);
    });
    res.status(201).json(row);
  });
  app.patch(base + '/:gid', (req, res) => {
    const { pid, gid } = req.params;
    const row = s.transaction(() => {
      const group = editableGroup(req);
      const name = groupName(s, pid, req.body?.name, group.parentId, gid);
      s.run('UPDATE document_groups SET name=? WHERE pid=? AND id=?', name, pid, gid);
      return { ...group, name };
    });
    res.json(row);
  });
  app.delete(base + '/:gid', (req, res) => {
    const { pid, gid } = req.params;
    s.transaction(() => {
      editableGroup(req);
      if (s.one('SELECT id FROM document_groups WHERE parentId=?', gid))
        reject(409, '请先处理此分组下的子分组');
      s.run('DELETE FROM document_groups WHERE pid=? AND id=?', pid, gid);
    });
    res.json({ ok: true });
  });
  app.patch('/api/projects/:pid/documents/:did/group', (req, res) => {
    const { pid, did } = req.params;
    const groupId = req.body?.groupId;
    s.transaction(() => {
      const role = access(req, pid, 'upload');
      const { doc } = document(req, did, 'upload');
      if (doc.pid !== Number(pid)) reject(404, '本项目没有此设计文件');
      if (groupId !== null) {
        if (!Number.isSafeInteger(groupId) || groupId < 1) reject(400, '分组无效');
        writableGroup(s, pid, groupId, role, req.user.id);
      }
      if (!s.run('UPDATE documents SET groupId=? WHERE pid=? AND id=?', groupId, pid, did).changes)
        reject(404, '本项目没有此设计文件');
    });
    res.json({ ok: true });
  });
}
