import { reject, text } from '../infra/storage.js';
import { itemFor } from '../releases/catalog.js';
import { ensureAsset } from '../assets/versions.js';
import { fillLegacyBoardFrames } from '../releases/partial-boards.js';
import { notifyMentionedMembers } from './mentions.js';

export function installComments(app, s, c) {
  s.transaction(() => {
    s.run(`CREATE TABLE IF NOT EXISTS comment_replies(
      id INTEGER PRIMARY KEY AUTOINCREMENT, comment INTEGER NOT NULL REFERENCES comments ON DELETE CASCADE,
      uid INTEGER NOT NULL REFERENCES users, body TEXT NOT NULL, created TEXT NOT NULL)`);
    s.run('CREATE INDEX IF NOT EXISTS replies_by_comment ON comment_replies(comment,id)');
    s.run(`CREATE TABLE IF NOT EXISTS comment_reads(
      comment INTEGER NOT NULL REFERENCES comments ON DELETE CASCADE, uid INTEGER NOT NULL REFERENCES users,
      lastReply INTEGER NOT NULL, PRIMARY KEY(comment,uid))`);
  });
  const canDeleteComment = (user, comment) => Boolean(user.admin) || user.id === comment.uid;
  function requireThread(release, commentId) {
    const thread = s.one(
      'SELECT id,board FROM comments WHERE release=? AND id=?',
      release.id,
      commentId
    );
    if (!thread) reject(404, '当前交付中没有此评论');
    return thread;
  }
  function setReadThrough(comment, uid, lastReply) {
    return s.run(
      `INSERT INTO comment_reads(comment,uid,lastReply) VALUES(?,?,?)
      ON CONFLICT(comment,uid) DO UPDATE SET lastReply=excluded.lastReply
      WHERE excluded.lastReply=-1 OR excluded.lastReply>lastReply`,
      comment,
      uid,
      lastReply
    );
  }
  function notifyComments(release) {
    s.run(
      `INSERT INTO workspace_revisions(topic,owner,revision) VALUES('comments',?,1)
      ON CONFLICT(topic,owner) DO UPDATE SET revision=revision+1`,
      release
    );
  }
  app.get('/api/releases/:id/comments', (req, res) => {
    const row = c.release(req, req.params.id);
    const comments = s.all(
      'SELECT c.*,a.key AS boardKey,u.name author,u.removed AS authorRemoved FROM comments c JOIN assets a ON a.id=c.board JOIN users u ON u.id=c.uid WHERE release=? ORDER BY c.id',
      row.id
    );
    if (req.query.threads === '1') {
      const byId = new Map(comments.map((thread) => [thread.id, thread]));
      for (const thread of comments) thread.replies = [];
      for (const { comment, ...reply } of s.all(
        `SELECT r.*,u.name author,u.removed authorRemoved FROM comment_replies r
        JOIN comments c ON c.id=r.comment JOIN users u ON u.id=r.uid WHERE c.release=? ORDER BY r.id`,
        row.id
      )) {
        byId.get(comment).replies.push(reply);
      }
      const reads = new Map(
        s
          .all(
            `SELECT r.comment,r.lastReply FROM comment_reads r JOIN comments c ON c.id=r.comment
        WHERE c.release=? AND r.uid=?`,
            row.id,
            req.user.id
          )
          .map((r) => [r.comment, r.lastReply])
      );
      for (const thread of comments) {
        const lastSeen = reads.get(thread.id) ?? (thread.uid === req.user.id ? 0 : -1);
        thread.isRead = lastSeen >= (thread.replies.at(-1)?.id ?? 0);
      }
    }
    res.set('Cache-Control', 'private, no-store');
    res.json(
      comments.map((comment) => ({ ...comment, canDelete: canDeleteComment(req.user, comment) }))
    );
  });
  app.post('/api/releases/:id/comments/:commentId/replies', (req, res) => {
    const id = s.transaction(() => {
      const release = c.release(req, req.params.id, 'comment');
      const thread = requireThread(release, req.params.commentId);
      const body = text(req.body?.body, '回复内容', 1500);
      const created = new Date().toISOString();
      const id = s.insert(
        'INSERT INTO comment_replies(comment,uid,body,created) VALUES(?,?,?,?)',
        thread.id,
        req.user.id,
        body,
        created
      );
      setReadThrough(thread.id, req.user.id, id);
      notifyMentionedMembers(
        s,
        release,
        thread.board,
        req.user.id,
        body,
        `comment:${thread.id}:reply:${id}`,
        created
      );
      notifyComments(release.id);
      return id;
    });
    res.status(201).json({ id });
  });
  app.put('/api/releases/:id/comments/:commentId/read', (req, res) => {
    s.transaction(() => {
      const release = c.release(req, req.params.id);
      const thread = requireThread(release, req.params.commentId);
      const { read, lastReply = 0 } = req.body ?? {};
      if (
        typeof read !== 'boolean' ||
        !Number.isSafeInteger(lastReply) ||
        lastReply < 0 ||
        (lastReply &&
          !s.one('SELECT id FROM comment_replies WHERE comment=? AND id=?', thread.id, lastReply))
      )
        reject(400, '无效的评论阅读状态');
      if (setReadThrough(thread.id, req.user.id, read ? lastReply : -1).changes)
        notifyComments(release.id);
    });
    res.json({ ok: true });
  });
  app.delete('/api/releases/:id/comments/:commentId', (req, res) => {
    s.transaction(() => {
      const row = c.release(req, req.params.id);
      const comment = s.one(
        'SELECT id,uid FROM comments WHERE release=? AND id=?',
        row.id,
        req.params.commentId
      );
      if (!comment) reject(404, '当前交付中没有此评论');
      if (!canDeleteComment(req.user, comment)) reject(403, '当前账号没有删除此评论的权限');
      const job = `comment:${comment.id}`;
      s.run('DELETE FROM design_updates WHERE job=? OR job GLOB ?', job, job + ':reply:*');
      s.run('DELETE FROM comments WHERE release=? AND id=?', row.id, req.params.commentId);
    });
    res.json({ ok: true });
  });
  app.post('/api/releases/:id/comments', async (req, res) => {
    const row = c.release(req, req.params.id, 'comment');
    let board;
    if (typeof req.body.boardKey === 'string') {
      const key = req.body.boardKey;
      board = row.items.find((item) => item.kind === 'board' && item.key === key);
      if (!board) {
        const slices = row.items.filter((item) => item.kind === 'slice' && item.board === key);
        if (!slices.length) reject(404, '当前交付中没有此画板');
        await fillLegacyBoardFrames(s, row.items);
        board = { key, width: 1, height: 1 };
        for (const slice of slices) {
          board.width = Math.max(board.width, slice.boardWidth || slice.x + slice.width);
          board.height = Math.max(board.height, slice.boardHeight || slice.y + slice.height);
        }
      }
    } else {
      board = itemFor(row, req.body.board);
      if (board.kind !== 'board') reject(400, '请选择画板');
    }
    const { x, y, w = 0, h = 0 } = req.body;
    if (
      ![x, y, w, h].every(Number.isFinite) ||
      Math.min(x, y, w, h) < 0 ||
      x + w > board.width ||
      y + h > board.height
    )
      reject(400, '标注超出画板');
    const id = s.transaction(() => {
      if (!board.id) {
        const current = c.release(req, row.id, 'comment');
        if (current.revision !== row.revision) reject(409, '画板已更新，请刷新后重新标注');
        board.id = ensureAsset(s, row.doc, 'board', board.key);
      }
      const body = text(req.body.body, '标注内容', 1500);
      const created = new Date().toISOString();
      const id = s.insert(
        'INSERT INTO comments(release,board,uid,body,x,y,w,h,created) VALUES(?,?,?,?,?,?,?,?,?)',
        row.id,
        board.id,
        req.user.id,
        body,
        x,
        y,
        w,
        h,
        created
      );
      notifyMentionedMembers(s, row, board.id, req.user.id, body, `comment:${id}`, created);
      return id;
    });
    res.status(201).json({ id });
  });
}
