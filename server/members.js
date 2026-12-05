import { reject } from './storage.js';

export function installMembers(app, store, access, roles) {
  const base = '/api/projects/:pid';
  const manage = (req, res, next) => {
    access(req, req.params.pid, 'invite');
    next();
  };
  app.get(base + '/members', manage, (req, res) => {
    const { pid } = req.params;
    const members = store.all(
      'SELECT u.id,u.name,u.admin,m.role FROM members m JOIN users u ON u.id=m.uid WHERE m.pid=? ORDER BY u.admin DESC,u.name',
      pid
    );
    const invites = store.all(
      'SELECT rowid AS id, role, expires FROM invites WHERE pid=? AND used=0 AND expires>? ORDER BY rowid DESC',
      pid,
      Date.now()
    );
    res.json({ members, invites });
  });
  const editable = (req, res, next) => {
    const member = store.one(
      'SELECT u.admin FROM members m JOIN users u ON u.id=m.uid WHERE pid=? AND uid=?',
      req.params.pid,
      req.params.uid
    );
    if (!member) reject(404, '成员不在本项目');
    if (member.admin) reject(403, '全局管理员的项目权限由管理员身份决定');
    next();
  };
  app.patch(base + '/members/:uid', manage, editable, (req, res) => {
    if (!roles.includes(req.body.role)) reject(400, '角色无效');
    store.run(
      'UPDATE members SET role=? WHERE pid=? AND uid=?',
      req.body.role,
      req.params.pid,
      req.params.uid
    );
    res.json({ ok: true });
  });
  app.delete(base + '/members/:uid', manage, editable, (req, res) => {
    store.run('DELETE FROM members WHERE pid=? AND uid=?', req.params.pid, req.params.uid);
    res.json({ ok: true });
  });
  app.delete(base + '/invites/:id', manage, (req, res) => {
    const result = store.run(
      'UPDATE invites SET used=1 WHERE pid=? AND rowid=? AND used=0 AND expires>?',
      req.params.pid,
      req.params.id,
      Date.now()
    );
    if (!result.changes) reject(404, '未找到待用邀请');
    res.json({ ok: true });
  });
}
