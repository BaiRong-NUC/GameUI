import { reject } from '../infra/storage.js';
import { installPluginUpdates, pluginUpdateNote } from './plugin-updates.js';

const workspaceRecipients = ['plugin_recipients', 'workspace_recipients'];
const inboxRecipients = ['design_recipients', ...workspaceRecipients];

export function installUpdateInbox(app, s, access) {
  installPluginUpdates(app, s);
  s.run(`CREATE TABLE IF NOT EXISTS workspace_updates(
    job TEXT PRIMARY KEY NOT NULL CHECK(job GLOB 'workspace:?*'),
    title TEXT NOT NULL, note TEXT NOT NULL, created TEXT NOT NULL)`);
  s.run(`CREATE TABLE IF NOT EXISTS workspace_recipients(uid INTEGER REFERENCES users ON DELETE CASCADE,
    job TEXT REFERENCES workspace_updates ON DELETE CASCADE, isRead INTEGER NOT NULL DEFAULT 0,
    dismissed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,job))`);
  // Only a newly published announcement delivers mail. Restarts and retries keep each user's state.
  s.run(`CREATE TRIGGER IF NOT EXISTS deliver_workspace_update AFTER INSERT ON workspace_updates
    BEGIN
      INSERT INTO workspace_recipients(uid,job) SELECT id,NEW.job FROM users WHERE removed=0;
    END`);
  s.run(`CREATE TABLE IF NOT EXISTS design_updates(job TEXT PRIMARY KEY, sender INTEGER NOT NULL,
    release INTEGER NOT NULL REFERENCES releases ON DELETE CASCADE, created TEXT NOT NULL)`);
  s.run(`CREATE TABLE IF NOT EXISTS design_recipients(job TEXT REFERENCES design_updates ON DELETE CASCADE,
    uid INTEGER REFERENCES users ON DELETE CASCADE, PRIMARY KEY(uid,job))`);
  const columns = new Set(
    s.all('PRAGMA table_info(design_recipients)').map((column) => column.name)
  );
  if (!columns.has('isRead'))
    s.run('ALTER TABLE design_recipients ADD COLUMN isRead INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('dismissed'))
    s.run('ALTER TABLE design_recipients ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0');
  s.run('CREATE INDEX IF NOT EXISTS unread_recipients ON design_recipients(uid) WHERE isRead=0');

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

  function deliveries(user, unreadOnly = false) {
    const fields = unreadOnly
      ? ''
      : 'p.name project,p.id pid,d.name title,d.id doc,n.sender senderId,u.name sender,n.created,b.note,';
    return s
      .all(
        `SELECT ${fields} r.id release,n.job,a.isRead,b.board,
      CASE WHEN b.board IS NOT NULL THEN (SELECT json_extract(i.value,'$.name') FROM json_each(r.items) i
        WHERE json_extract(i.value,'$.id')=b.board AND json_extract(i.value,'$.kind')='board' LIMIT 1) END boardName
      FROM design_recipients a JOIN design_updates n USING(job) LEFT JOIN board_notifications b USING(job)
      JOIN releases r ON r.id=n.release JOIN documents d ON d.id=r.doc JOIN projects p ON p.id=d.pid
      JOIN members m ON m.pid=p.id AND m.uid=a.uid
      JOIN users u ON u.id=n.sender WHERE a.uid=? AND a.dismissed=0 ${unreadOnly ? 'AND a.isRead=0' : 'ORDER BY n.created DESC,n.rowid DESC'}`,
        user.id
      )
      .flatMap(({ board, boardName, note, job, isRead, ...row }) => {
        const thread = /^comment:(\d+)(?::reply:(\d+)|:notify:\d+:\d+)?$/.exec(job);
        const requested = Boolean(thread && job.includes(':notify:'));
        if (board != null && boardName == null) {
          if (!thread) return [];
          const partial = s.one(
            `SELECT a.key,i.value->>'boardName' AS name FROM releases r
            JOIN assets a ON a.doc=r.doc AND a.id=? JOIN json_each(r.items) i
            WHERE r.id=? AND i.value->>'kind'='slice' AND i.value->>'board'=a.key LIMIT 1`,
            board,
            row.release
          );
          if (!partial) return [];
          board = `slices:${partial.key}`;
          boardName = partial.name || `画板 ${partial.key}`;
        }
        const notification = {
          ...row,
          job,
          isRead: Boolean(isRead),
          canView: true,
          category: thread ? 'comments' : 'updates'
        };
        if (board != null) Object.assign(notification, { board, boardName, note });
        if (thread) notification.commentId = Number(thread[1]);
        if (requested) notification.commentNotification = true;
        if (thread?.[2]) notification.replyId = Number(thread[2]);
        return [notification];
      });
  }
  app.get('/api/me/design-updates', (req, res) => {
    const plugins = s
      .all(
        `SELECT job,version AS pluginVersion,created,isRead FROM plugin_recipients
         JOIN plugin_updates USING(job) WHERE uid=? AND dismissed=0`,
        req.user.id
      )
      .map((item) => ({
        ...item,
        title: `PS 插件 v${item.pluginVersion} 已发布`,
        note: pluginUpdateNote(item.pluginVersion, req.get('host'))
      }));
    const updates = s
      .all(
        `SELECT job,title,note,created,isRead FROM workspace_recipients
         JOIN workspace_updates USING(job) WHERE uid=? AND dismissed=0`,
        req.user.id
      )
      .concat(plugins)
      .map((item) => ({
        ...item,
        workspaceUpdate: true,
        isRead: Boolean(item.isRead),
        category: 'updates',
        sender: 'GameUI Studio',
        senderId: 0,
        project: '工作台',
        pid: 0
      }));
    const items = deliveries(req.user).concat(updates);
    items.sort((a, b) => b.created.localeCompare(a.created));
    res.set('Cache-Control', 'private, no-store').json(items);
  });
  app.get('/api/me/inbox-counts', (req, res) => {
    const counts = { comments: 0, updates: 0 };
    for (const item of deliveries(req.user, true)) counts[item.category]++;
    for (const table of workspaceRecipients)
      counts.updates += s.one(
        `SELECT count(*) n FROM ${table} WHERE uid=? AND isRead=0 AND dismissed=0`,
        req.user.id
      ).n;
    if (req.user.admin)
      counts.requests = s.one(`SELECT count(*) n FROM name_requests r JOIN users u ON u.id=r.uid
      WHERE r.status='pending' AND u.removed=0`).n;
    res.set('Cache-Control', 'private, no-store').json(counts);
  });
  app.put('/api/me/design-updates/read', (req, res) => {
    const jobs = req.body?.jobs;
    if (
      !Array.isArray(jobs) ||
      !jobs.length ||
      jobs.some((job) => typeof job !== 'string' || !job.length)
    )
      reject(400, '请选择要标为已读的通知');
    s.transaction(() => {
      for (const table of inboxRecipients)
        s.run(
          `UPDATE ${table} SET isRead=1 WHERE uid=? AND isRead=0 AND dismissed=0
          AND job IN (SELECT value FROM json_each(?))`,
          req.user.id,
          JSON.stringify(jobs)
        );
    });
    res.json({ ok: true });
  });
  app.delete('/api/me/design-updates/:job', (req, res) => {
    s.transaction(() => {
      for (const table of inboxRecipients)
        s.run(
          `UPDATE ${table} SET dismissed=1 WHERE uid=? AND job=? AND dismissed=0`,
          req.user.id,
          req.params.job
        );
    });
    res.json({ ok: true });
  });
}
