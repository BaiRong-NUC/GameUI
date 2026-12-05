import { reject, text } from '../infra/storage.js';

export function installProjects(app, s, capabilities) {
  app.get('/api/projects', (req, res) => {
    const rows = req.user.admin
      ? s.all("SELECT *, 'owner' role FROM projects ORDER BY id")
      : s.all(
          'SELECT p.*,m.role FROM projects p JOIN members m ON p.id=m.pid WHERE m.uid=? ORDER BY p.id',
          req.user.id
        );
    res.json(rows.map((p) => ({ ...p, permissions: capabilities[p.role] })));
  });
  app.post('/api/projects', (req, res) => {
    if (!req.user.admin) reject(403, '只有管理员可以新建项目');
    const id = s.transaction(() => {
      const id = s.insert('INSERT INTO projects(name) VALUES(?)', text(req.body.name, '项目名称'));
      s.run('INSERT INTO members VALUES(?,?,?)', id, req.user.id, 'owner');
      return id;
    });
    res.status(201).json({ id });
  });
}
