import { reject, text } from '../infra/storage.js';

export function installProjectCreation(app, s) {
  app.post('/api/projects', (req, res) => {
    if (!req.user.admin) reject(403, '只有管理员可以新建项目');
    const id = s.transaction(() => {
      const id = s.nextNumber('projects', s.one('SELECT max(id) AS n FROM projects').n);
      s.run('INSERT INTO projects(id,name) VALUES(?,?)', id, text(req.body.name, '项目名称'));
      s.run('INSERT INTO members VALUES(?,?,?)', id, req.user.id, 'owner');
      s.run('INSERT INTO project_leads(pid,uid) VALUES(?,?)', id, req.user.id);
      return id;
    });
    res.status(201).json({ id });
  });
}
