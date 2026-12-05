import { reject } from '../infra/storage.js';

export function installProjectLibrary(app, s, access, capabilities) {
  const fields = `p.id,p.name,l.uid AS leadId,u.name AS leadName,
    (SELECT json_group_array(json_object('id',u2.id,'name',u2.name,'role',m2.role) ORDER BY u2.name,u2.id)
     FROM members m2 JOIN users u2 ON u2.id=m2.uid WHERE m2.pid=p.id) AS people`;
  const from = `FROM projects p
    LEFT JOIN project_leads l ON l.pid=p.id LEFT JOIN users u ON u.id=l.uid`;
  const describe = ({ id, name, leadId, leadName, people }, role) => ({
    id,
    name,
    role,
    permissions: capabilities[role],
    members: JSON.parse(people),
    lead: leadId == null ? null : { id: leadId, name: leadName }
  });
  app.get('/api/projects', (req, res) => {
    const rows = req.user.admin
      ? s.all(`SELECT ${fields} ${from} ORDER BY p.id`)
      : s.all(
          `SELECT ${fields},m.role ${from} JOIN members m ON m.pid=p.id WHERE m.uid=? ORDER BY p.id`,
          req.user.id
        );
    res.json(rows.map((row) => describe(row, req.user.admin ? 'owner' : row.role)));
  });
  app.get('/api/projects/:pid', (req, res) => {
    const role = access(req, req.params.pid);
    res.json(describe(s.one(`SELECT ${fields} ${from} WHERE p.id=?`, req.params.pid), role));
  });
  app.patch('/api/projects/:pid/lead', (req, res) => {
    if (!req.user.admin) reject(403, '只有工作台管理员可以设置项目负责人');
    const { pid } = req.params;
    const uid = req.body?.uid;
    const lead = s.transaction(() => {
      access(req, pid);
      if (uid === null) {
        s.run('DELETE FROM project_leads WHERE pid=?', pid);
        return null;
      }
      if (!Number.isSafeInteger(uid) || uid < 1) reject(400, '账号无效');
      const user = s.one(
        'SELECT u.id,u.name FROM members m JOIN users u ON u.id=m.uid WHERE m.pid=? AND m.uid=?',
        pid,
        uid
      );
      if (!user) reject(400, '负责人须为本项目成员');
      s.run(
        `INSERT INTO project_leads(pid,uid) VALUES(?,?)
         ON CONFLICT(pid) DO UPDATE SET uid=excluded.uid`,
        pid,
        uid
      );
      return user;
    });
    res.json({ lead });
  });
}
