import { reject } from '../infra/storage.js';
import { itemFor } from '../releases/catalog.js';
import { capabilities } from '../identity/auth.js';
import { canvasBoards } from '../documents/canvas-boards.js';

export function canReadUpdate(confirmed, admin, lead, role) {
  return Boolean(confirmed || admin || lead || capabilities[role]?.includes('upload'));
}

export function installBoardNotifications(app, s, catalog) {
  s.run(`CREATE TABLE IF NOT EXISTS board_notifications(
    job TEXT PRIMARY KEY REFERENCES design_updates ON DELETE CASCADE,
    board INTEGER NOT NULL, note TEXT NOT NULL)`);

  app.post('/api/projects/:pid/board-notifications', (req, res) => {
    const { doc, release, board, recipients, note = '', requestId } = req.body ?? {};
    if (![doc, release, board].every((id) => Number.isSafeInteger(id) && id > 0))
      reject(400, '请选择要通知的画板');
    if (!Array.isArray(recipients) || !recipients.length || !recipients.every(Number.isSafeInteger))
      reject(400, '请选择项目成员');
    if (typeof note !== 'string' || note.length > 1500) reject(400, '附言最多可填写 1500 个字符');
    if (typeof requestId !== 'string' || !/^[a-f0-9]{32}$/.test(requestId))
      reject(400, '通知请求编号无效');
    const ids = [...new Set(recipients)].sort((a, b) => a - b);
    const job = `board:${req.user.id}:${requestId}`;
    s.transaction(() => {
      const { row, doc: document, role } = catalog.readRelease(req, release, 'comment');
      if (document.id !== doc || document.pid !== Number(req.params.pid))
        reject(404, '画板不属于此设计文件或项目');
      if (itemFor(row, board).kind !== 'board') reject(400, '请选择画板');

      const members = s.all(
        `SELECT m.uid,m.role,u.admin,l.uid lead FROM members m
        JOIN users u ON u.id=m.uid LEFT JOIN project_leads l USING(pid,uid)
        WHERE m.pid=? AND m.uid<>? AND u.removed=0`,
        req.params.pid,
        req.user.id
      );
      const allowed = new Set(
        members
          .filter((m) => canReadUpdate(row.confirmed, m.admin, m.lead, m.role))
          .map((m) => m.uid)
      );
      if (ids.some((id) => !allowed.has(id)))
        reject(403, '收件人须为可查看此版本的其他项目成员，请重新选择');

      const previous = s.one(
        `SELECT n.release,b.board,b.note FROM design_updates n
        JOIN board_notifications b USING(job) WHERE n.job=?`,
        job
      );
      if (previous) {
        const original = s.all('SELECT uid FROM design_recipients WHERE job=? ORDER BY uid', job);
        if (
          previous.release !== release ||
          previous.board !== board ||
          previous.note !== note.trim() ||
          ids.length !== original.length ||
          ids.some((id, i) => id !== original[i].uid)
        )
          reject(409, '此请求已发送，请重新打开通知窗口');
        return;
      }
      if (!canvasBoards(s, release, document, role, req.user.id).some((b) => b.id === board))
        reject(404, '画板已从画布移除，请刷新后重新选择');
      s.run(
        'INSERT INTO design_updates(job,sender,release,created) VALUES(?,?,?,?)',
        job,
        req.user.id,
        release,
        new Date().toISOString()
      );
      s.run(
        'INSERT INTO board_notifications(job,board,note) VALUES(?,?,?)',
        job,
        board,
        note.trim()
      );
      for (const id of ids) s.run('INSERT INTO design_recipients(job,uid) VALUES(?,?)', job, id);
    });
    res.json({ recipients: ids.length });
  });
}
