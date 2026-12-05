import { reject, text } from '../infra/storage.js';

import { removeProjectMemberships } from '../projects/library.js';

export function installMembers(app, store, access, roles) {
  const base = '/api/projects/:pid';
  const manage = (req, res, next) => {
    access(req, req.params.pid, 'invite');
    next();
  };
  app.get(base + '/member-candidates', manage, (req, res) => {
    const prefix = text(req.query.name, '账号名称');
    res.json(
      store.all(
        `SELECT u.id,u.name FROM users u WHERE u.admin=0 AND u.removed=0 AND instr(u.name,?)=1
       AND NOT EXISTS (SELECT 1 FROM members m WHERE m.pid=? AND m.uid=u.id)
       ORDER BY u.name LIMIT 20`,
        prefix,
        req.params.pid
      )
    );
  });
  app.post(base + '/members', manage, (req, res) => {
    const { uid, role } = req.body ?? {};
    if (!roles.includes(role)) reject(400, '角色无效');
    if (!Number.isSafeInteger(uid) || uid < 1) reject(400, '账号无效');
    const account = store.one('SELECT id FROM users WHERE id=? AND admin=0 AND removed=0', uid);
    if (!account) reject(404, '未找到可添加的账号');
    const added = store.run(
      'INSERT INTO members(pid,uid,role) VALUES(?,?,?) ON CONFLICT(pid,uid) DO NOTHING',
      req.params.pid,
      uid,
      role
    );
    if (!added.changes) reject(409, '账号已在本项目，请在成员列表中修改角色');
    res.status(201).json({ ok: true });
  });
  app.get(base + '/members', manage, (req, res) => {
    const { pid } = req.params;
    const members = store.all(
      `SELECT u.id,u.name,u.admin,m.role,l.uid IS NOT NULL AS isLead FROM members m
       JOIN users u ON u.id=m.uid LEFT JOIN project_leads l USING(pid,uid)
       WHERE m.pid=? ORDER BY u.admin DESC,isLead DESC,u.name`,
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
    store.transaction(() => removeProjectMemberships(store, req.params.uid, req.params.pid));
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
