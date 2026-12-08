import { reject, text } from '../infra/storage.js';
import { projectStats } from '../releases/storage-usage.js';

function defaultLead(s, pid) {
  const admin = s.one('SELECT id,name FROM users WHERE admin=1 AND removed=0 ORDER BY id LIMIT 1');
  if (!admin) reject(409, '没有可接任的工作台管理员');
  s.run("INSERT OR IGNORE INTO members(pid,uid,role) VALUES(?,?,'owner')", pid, admin.id);
  s.run('INSERT INTO project_leads(pid,uid) VALUES(?,?)', pid, admin.id);
  return admin;
}

// Called inside the same transaction as membership or account removal.
export function removeProjectMemberships(s, uid, pid) {
  const filter = pid === undefined ? 'uid=?' : 'uid=? AND pid=?';
  const params = pid === undefined ? [uid] : [uid, pid];
  const affected = s.all(`SELECT pid FROM project_leads WHERE ${filter}`, ...params);
  s.run(`DELETE FROM members WHERE ${filter}`, ...params);
  for (const project of affected) {
    if (!s.one('SELECT uid FROM project_leads WHERE pid=?', project.pid))
      defaultLead(s, project.pid);
  }
}

export function installProjectLibrary(app, s, access, capabilities) {
  const fields = `p.id,p.name,
    (SELECT json_group_array(json_object('id',u.id,'name',u.name) ORDER BY u.id)
     FROM project_leads l JOIN users u ON u.id=l.uid WHERE l.pid=p.id) AS leads,
    (SELECT json_group_array(json_object('id',u2.id,'name',u2.name,'role',m2.role,'admin',u2.admin) ORDER BY u2.name,u2.id)
     FROM members m2 JOIN users u2 ON u2.id=m2.uid WHERE m2.pid=p.id) AS people`;
  function describe(row, user) {
    const members = JSON.parse(row.people),
      leads = JSON.parse(row.leads);
    const role = user.admin ? 'owner' : members.find((m) => m.id === user.id).role;
    const manages = leads.some((person) => person.id === user.id);
    return {
      id: row.id,
      name: row.name,
      role,
      permissions: capabilities[manages ? 'owner' : role],
      members,
      leads,
      lead: leads[0] ?? null
    };
  }
  app.get('/api/projects', (req, res) => {
    const rows = req.user.admin
      ? s.all(`SELECT ${fields} FROM projects p ORDER BY p.id`)
      : s.all(
          `SELECT ${fields} FROM projects p JOIN members m ON m.pid=p.id WHERE m.uid=? ORDER BY p.id`,
          req.user.id
        );
    res.json(rows.map((row) => describe(row, req.user)));
  });
  app.get('/api/projects/:pid', (req, res) => {
    access(req, req.params.pid);
    res.json(
      describe(s.one(`SELECT ${fields} FROM projects p WHERE p.id=?`, req.params.pid), req.user)
    );
  });
  app.get('/api/projects/:pid/stats', (req, res) => {
    const role = access(req, req.params.pid);
    res.json(projectStats(s, req.params.pid, capabilities[role].includes('upload')));
  });
  app.patch('/api/projects/:pid', (req, res) => {
    const { pid } = req.params;
    const name = s.transaction(() => {
      access(req, pid, 'rename');
      const next = text(req.body?.name, '项目名称');
      const { changes } = s.run(
        'UPDATE projects SET name=? WHERE id=? AND name=?',
        next,
        pid,
        req.body.previous ?? null
      );
      if (!changes) reject(409, '项目名称已变更，请刷新后重试');
      return next;
    });
    res.json({ name });
  });
  app.patch('/api/projects/:pid/lead', (req, res) => {
    if (!req.user.admin) reject(403, '只有工作台管理员可以设置项目管理员');
    const { pid } = req.params;
    const { uid, uids, previous } = req.body ?? {};
    const multiple = uids !== undefined;
    const selected = multiple ? uids : uid === null ? [] : [uid];
    if (!Array.isArray(selected) || !selected.every((id) => Number.isSafeInteger(id) && id > 0))
      reject(400, '账号无效');
    const leads = s.transaction(() => {
      access(req, pid);
      const current = s
        .all('SELECT uid FROM project_leads WHERE pid=? ORDER BY uid', pid)
        .map((row) => row.uid);
      if (
        (!multiple && current.length > 1) ||
        (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(current))
      )
        reject(409, '项目管理员名单已变更，请刷新后重试');
      const ids = new Set(selected);
      const members = s
        .all(
          'SELECT u.id,u.name FROM members m JOIN users u ON u.id=m.uid WHERE m.pid=? ORDER BY u.id',
          pid
        )
        .filter((m) => ids.has(m.id));
      if (members.length !== ids.size) reject(400, '项目管理员须为本项目成员');
      s.run('DELETE FROM project_leads WHERE pid=?', pid);
      for (const member of members)
        s.run('INSERT INTO project_leads(pid,uid) VALUES(?,?)', pid, member.id);
      if (!members.length) members.push(defaultLead(s, pid));
      return members;
    });
    res.json(multiple ? { leads } : { lead: leads[0] ?? null });
  });
}
