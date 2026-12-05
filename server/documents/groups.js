import { reject, text } from '../infra/storage.js';

function groupName(s, pid, value, id = 0) {
  const name = text(value, '分组名称');
  if (s.one('SELECT id FROM document_groups WHERE pid=? AND name=? AND id<>?', pid, name, id))
    reject(409, '本项目已有同名分组');
  return name;
}

export function createGroup(s, pid, name) {
  return s.insert(
    'INSERT INTO document_groups(pid,name) VALUES(?,?)',
    pid,
    groupName(s, pid, name)
  );
}

export function importGroup(s, pid, { groupId, groupName }) {
  if (groupId && groupName) reject(400, '请选择一个目标分组');
  if (groupName !== undefined) return createGroup(s, pid, groupName);
  if (!groupId) return null;
  const group = s.one('SELECT id FROM document_groups WHERE pid=? AND id=?', pid, groupId);
  if (!group) reject(404, '目标分组已移除或不属于此项目');
  return group.id;
}

export function installDocumentGroups(app, s, access) {
  const base = '/api/projects/:pid/groups';
  const group = (pid, id) => {
    const row = s.one('SELECT id,pid,name FROM document_groups WHERE pid=? AND id=?', pid, id);
    if (!row) reject(404, '本项目没有此分组');
    return row;
  };
  app.get(base, (req, res) => {
    const { pid } = req.params;
    access(req, pid);
    res.json(s.all('SELECT id,pid,name FROM document_groups WHERE pid=? ORDER BY name,id', pid));
  });
  app.post(base, (req, res) => {
    const { pid } = req.params;
    const row = s.transaction(() => {
      access(req, pid, 'upload');
      const id = createGroup(s, pid, req.body?.name);
      return group(pid, id);
    });
    res.status(201).json(row);
  });
  app.patch(base + '/:gid', (req, res) => {
    const { pid, gid } = req.params;
    const row = s.transaction(() => {
      access(req, pid, 'upload');
      group(pid, gid);
      s.run(
        'UPDATE document_groups SET name=? WHERE pid=? AND id=?',
        groupName(s, pid, req.body?.name, gid),
        pid,
        gid
      );
      return group(pid, gid);
    });
    res.json(row);
  });
  app.delete(base + '/:gid', (req, res) => {
    const { pid, gid } = req.params;
    s.transaction(() => {
      access(req, pid, 'upload');
      if (!s.run('DELETE FROM document_groups WHERE pid=? AND id=?', pid, gid).changes)
        reject(404, '本项目没有此分组');
    });
    res.json({ ok: true });
  });
  app.patch('/api/projects/:pid/documents/:did/group', (req, res) => {
    const { pid, did } = req.params;
    const groupId = req.body?.groupId;
    s.transaction(() => {
      access(req, pid, 'upload');
      if (groupId !== null) {
        if (!Number.isSafeInteger(groupId) || groupId < 1) reject(400, '分组无效');
        group(pid, groupId);
      }
      if (!s.run('UPDATE documents SET groupId=? WHERE pid=? AND id=?', groupId, pid, did).changes)
        reject(404, '本项目没有此设计文件');
    });
    res.json({ ok: true });
  });
}
