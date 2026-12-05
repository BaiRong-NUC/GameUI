import { reject } from '../infra/storage.js';

import { removeProjectMemberships } from '../projects/library.js';

export function installMemberDirectory(app, s) {
  app.get('/api/settings/members', (req, res) => {
    if (!req.user.admin) reject(403, '只有工作台管理员可以查看工作台成员');
    const rows =
      s.all(`SELECT u.id,u.name,u.admin,p.id AS pid,p.name AS projectName,m.role FROM users u
      LEFT JOIN members m ON m.uid=u.id LEFT JOIN projects p ON p.id=m.pid
      WHERE u.removed=0
      ORDER BY u.admin DESC,u.name COLLATE NOCASE,u.id,p.name COLLATE NOCASE,p.id`);
    const members = [];
    for (const { id, name, admin, pid, projectName, role } of rows) {
      if (members.at(-1)?.id !== id) members.push({ id, name, admin, projects: [] });
      if (pid != null) members.at(-1).projects.push({ id: pid, name: projectName, role });
    }
    res.json({ members });
  });
  app.delete('/api/settings/members/:uid', (req, res) => {
    if (!req.user.admin) reject(403, '只有工作台管理员可以移除账号');
    const { uid } = req.params;
    s.transaction(() => {
      const account = s.one('SELECT admin FROM users WHERE id=? AND removed=0', uid);
      if (!account) reject(404, '账号不存在或已移除');
      if (account.admin) reject(403, '无法移除工作台管理员');
      s.run("UPDATE users SET removed=1,hash='' WHERE id=?", uid);
      s.run('DELETE FROM sessions WHERE uid=?', uid);
      removeProjectMemberships(s, uid);
    });
    res.json({ ok: true });
  });
}
