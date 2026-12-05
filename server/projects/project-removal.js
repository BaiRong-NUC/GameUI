import { digest, reject } from '../infra/storage.js';
import { collect, removeDocument } from '../releases/release-removal.js';

export function installProjectRemoval(app, s) {
  function review(req) {
    if (!req.user.admin) reject(403, '只有工作台管理员可以删除项目');
    const pid = req.params.pid;
    const project = s.one('SELECT id,name FROM projects WHERE id=?', pid);
    if (!project) reject(404, '项目不存在');
    const documents = s.all('SELECT id,groupId FROM documents WHERE pid=? ORDER BY id', pid);
    const groups = s.all(
      'SELECT id,name,parentId FROM document_groups WHERE pid=? ORDER BY id',
      pid
    );
    const releases = s.all(
      `SELECT r.id,r.revision,r.confirmed FROM releases r JOIN documents d ON d.id=r.doc WHERE d.pid=? ORDER BY r.id`,
      pid
    );
    const comments = s.one(
      `SELECT count(*) AS n,max(c.id) AS last FROM comments c JOIN releases r ON r.id=c.release JOIN documents d ON d.id=r.doc WHERE d.pid=?`,
      pid
    );
    const members = s.all('SELECT uid,role FROM members WHERE pid=? ORDER BY uid', pid);
    const invites = s.all('SELECT token,used FROM invites WHERE pid=? ORDER BY token', pid);
    return {
      ...project,
      documents: documents.length,
      groups: groups.length,
      versions: releases.length,
      comments: comments.n,
      members: members.length,
      token: digest(
        JSON.stringify([project, documents, groups, releases, comments, members, invites])
      )
    };
  }
  app.get('/api/projects/:pid/removal', (req, res) => res.json(s.transaction(() => review(req))));
  app.delete('/api/projects/:pid', (req, res) => {
    s.transaction(() => {
      const current = review(req);
      if (req.body?.token !== current.token) reject(409, '项目内容已变化，请重新核对删除范围');
      if (req.body?.name !== current.name) reject(400, '请输入完整项目名称');
      for (const doc of s.all('SELECT id FROM documents WHERE pid=?', current.id))
        removeDocument(s, doc.id);
      s.run('DELETE FROM document_groups WHERE pid=?', current.id);
      s.run('DELETE FROM document_creator_counters WHERE pid=?', current.id);
      s.run('DELETE FROM invites WHERE pid=?', current.id);
      s.run('DELETE FROM members WHERE pid=?', current.id);
      s.retireNumber('projects', current.id);
      s.run('DELETE FROM projects WHERE id=?', current.id);
    });
    res.json({ ok: true, cleanupPending: collect(s) });
  });
}
