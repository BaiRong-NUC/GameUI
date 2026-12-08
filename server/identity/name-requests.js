import { reject, text } from '../infra/storage.js';

export function installNameRequests(app, s) {
  s.transaction(() => {
    if (!s.all('PRAGMA table_info(users)').some((column) => column.name === 'loginName'))
      s.run('ALTER TABLE users ADD COLUMN loginName TEXT');
    s.run('CREATE UNIQUE INDEX IF NOT EXISTS user_login ON users(coalesce(loginName,name))');
    s.run(`CREATE TABLE IF NOT EXISTS name_requests(id INTEGER PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users,
      original TEXT NOT NULL, requested TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      created TEXT NOT NULL, reviewer INTEGER REFERENCES users)`);
    s.run(
      "CREATE UNIQUE INDEX IF NOT EXISTS pending_name_request ON name_requests(uid) WHERE status='pending'"
    );
  });
  function available(uid, name) {
    if (s.one('SELECT id FROM users WHERE id<>? AND (name=? OR loginName=?)', uid, name, name))
      reject(409, '这个名字已被使用');
  }
  function rename(uid, name) {
    s.run('UPDATE users SET loginName=coalesce(loginName,name),name=? WHERE id=?', name, uid);
  }
  app.get('/api/me/name-request', (req, res) =>
    res.json({
      request:
        s.one(
          'SELECT requested,status FROM name_requests WHERE uid=? ORDER BY id DESC LIMIT 1',
          req.user.id
        ) ?? null
    })
  );
  app.post('/api/me/name-request', (req, res) => {
    const name = text(req.body?.name, '新显示名');
    const result = s.transaction(() => {
      if (name === req.user.name) reject(400, '请输入新的显示名');
      available(req.user.id, name);
      if (req.user.admin) {
        rename(req.user.id, name);
        s.run(
          `UPDATE name_requests SET status=CASE WHEN requested=? THEN 'approved' ELSE 'rejected' END, reviewer=?
          WHERE uid=? AND status='pending'`,
          name,
          req.user.id,
          req.user.id
        );
        return { status: 'approved' };
      }
      if (s.one("SELECT id FROM name_requests WHERE uid=? AND status='pending'", req.user.id))
        reject(409, '已有改名申请正在审核');
      const id = s.insert(
        'INSERT INTO name_requests(uid,original,requested,created) VALUES(?,?,?,?)',
        req.user.id,
        req.user.name,
        name,
        new Date().toISOString()
      );
      return { id, status: 'pending' };
    });
    res.status(result.status === 'pending' ? 201 : 200).json(result);
  });
  function admin(req) {
    if (!req.user.admin) reject(403, '只有工作台管理员可以审核改名');
  }
  app.get('/api/settings/inbox', (req, res) => {
    admin(req);
    res.json(
      s.all(`SELECT r.id,r.original,r.requested,r.created FROM name_requests r JOIN users u ON u.id=r.uid
      WHERE r.status='pending' AND u.removed=0 ORDER BY r.id`)
    );
  });
  app.post('/api/settings/inbox/:id', (req, res) => {
    admin(req);
    const status = req.body?.status;
    if (!['approved', 'rejected'].includes(status)) reject(400, '请选择同意或拒绝');
    s.transaction(() => {
      const r = s.one(
        `SELECT r.* FROM name_requests r JOIN users u ON u.id=r.uid
        WHERE r.id=? AND r.status='pending' AND u.removed=0`,
        req.params.id
      );
      if (!r) reject(409, '申请已处理或账号已移除');
      if (status === 'approved') {
        available(r.uid, r.requested);
        rename(r.uid, r.requested);
      }
      s.run('UPDATE name_requests SET status=?,reviewer=? WHERE id=?', status, req.user.id, r.id);
    });
    res.json({ ok: true });
  });
}
