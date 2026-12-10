import { reject } from '../infra/storage.js';
import { canReadUpdate } from './board-notifications.js';
export { canReadUpdate };

export function installUpdateInbox(app, s, access) {
  s.run(`CREATE TABLE IF NOT EXISTS design_updates(job TEXT PRIMARY KEY, sender INTEGER NOT NULL,
    release INTEGER NOT NULL REFERENCES releases ON DELETE CASCADE, created TEXT NOT NULL)`);
  s.run(`CREATE TABLE IF NOT EXISTS design_recipients(job TEXT REFERENCES design_updates ON DELETE CASCADE,
    uid INTEGER REFERENCES users ON DELETE CASCADE, PRIMARY KEY(uid,job))`);

  app.post('/api/projects/:pid/design-updates', (req, res) => {
    const pid = Number(req.params.pid);
    access(req, pid, 'upload');
    const ids = req.body?.jobs;
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string'))
      reject(400, '请选择已上传的画板');
    const recipients = s.transaction(() => {
      const members = new Set();
      for (const id of new Set(ids)) {
        const job = s.one(
          `SELECT r.id FROM import_jobs j JOIN releases r ON r.id=json_extract(j.result,'$.id')
          JOIN documents d ON d.id=r.doc AND d.pid=j.pid WHERE j.id=? AND j.uid=? AND j.pid=?
          AND j.phase='done' AND json_extract(j.options,'$.format')='plugin'`,
          id,
          req.user.id,
          pid
        );
        if (!job) reject(409, '上传任务不可用，请核对交付结果');
        if (!s.one('SELECT job FROM design_updates WHERE job=?', id)) {
          s.run(
            'INSERT INTO design_updates VALUES(?,?,?,?)',
            id,
            req.user.id,
            job.id,
            new Date().toISOString()
          );
          s.run(
            `INSERT INTO design_recipients(job,uid) SELECT ?,m.uid FROM members m JOIN users u ON u.id=m.uid
            WHERE m.pid=? AND m.uid<>? AND u.removed=0`,
            id,
            pid,
            req.user.id
          );
        }
        for (const row of s.all('SELECT uid FROM design_recipients WHERE job=?', id))
          members.add(row.uid);
      }
      return members.size;
    });
    res.json({ recipients });
  });

  app.get('/api/me/design-updates', (req, res) => {
    res.json(
      s
        .all(
          `SELECT p.name project,p.id pid,d.name title,d.id doc,r.id release,r.confirmed,
      u.name sender,n.created,m.role,l.uid lead,b.board,b.note,
      CASE WHEN b.board IS NOT NULL THEN (SELECT json_extract(i.value,'$.name') FROM json_each(r.items) i
        WHERE json_extract(i.value,'$.id')=b.board AND json_extract(i.value,'$.kind')='board' LIMIT 1) END boardName
      FROM design_recipients a JOIN design_updates n USING(job) LEFT JOIN board_notifications b USING(job)
      JOIN releases r ON r.id=n.release JOIN documents d ON d.id=r.doc JOIN projects p ON p.id=d.pid
      JOIN members m ON m.pid=p.id AND m.uid=a.uid LEFT JOIN project_leads l ON l.pid=m.pid AND l.uid=m.uid
      JOIN users u ON u.id=n.sender WHERE a.uid=? ORDER BY n.created DESC,n.rowid DESC`,
          req.user.id
        )
        .flatMap(({ confirmed, role, lead, board, boardName, note, ...row }) => {
          const canView = canReadUpdate(confirmed, req.user.admin, lead, role);
          if (board == null) return [{ ...row, canView }];
          return canView && boardName != null ? [{ ...row, canView, board, boardName, note }] : [];
        })
    );
  });
}
