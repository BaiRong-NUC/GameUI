import { reject, text } from '../infra/storage.js';
import { itemFor } from '../releases/catalog.js';
import { ensureAsset } from '../assets/versions.js';
import { fillLegacyBoardFrames } from '../releases/partial-boards.js';
import { notifyCommentMembers, sendCommentNotification } from './mentions.js';

export function installComments(app, s, c) {
  s.transaction(() => {
    s.run(`CREATE TABLE IF NOT EXISTS comment_replies(
      id INTEGER PRIMARY KEY AUTOINCREMENT, comment INTEGER NOT NULL REFERENCES comments ON DELETE CASCADE,
      uid INTEGER NOT NULL REFERENCES users, body TEXT NOT NULL, created TEXT NOT NULL)`);
    if (
      !s.all('PRAGMA table_info(comment_replies)').some((column) => column.name === 'parentReply')
    )
      s.run(
        'ALTER TABLE comment_replies ADD COLUMN parentReply INTEGER REFERENCES comment_replies(id)'
      );
    s.run('CREATE INDEX IF NOT EXISTS replies_by_comment ON comment_replies(comment,id)');
    s.run(
      'CREATE INDEX IF NOT EXISTS replies_by_parent ON comment_replies(parentReply) WHERE parentReply IS NOT NULL'
    );
    s.run(`CREATE TABLE IF NOT EXISTS comment_reads(
      comment INTEGER NOT NULL REFERENCES comments ON DELETE CASCADE, uid INTEGER NOT NULL REFERENCES users,
      lastReply INTEGER NOT NULL, PRIMARY KEY(comment,uid))`);
  });
  function readComments(user, { row, doc, role }, commentId) {
    const list = commentId === undefined;
    return s
      .all(
        `SELECT c.*,a.key AS boardKey,u.name AS author,u.removed AS authorRemoved,
        (u.removed OR (u.admin=0 AND m.uid IS NULL)) AS formerMember
       FROM comments c JOIN assets a ON a.id=c.board JOIN users u ON u.id=c.uid
       LEFT JOIN members m ON m.pid=? AND m.uid=c.uid
       WHERE c.release=? ${list ? 'ORDER BY c.id' : 'AND c.id=?'}`,
        doc.pid,
        row.id,
        ...(list ? [] : [commentId])
      )
      .map(({ formerMember, ...comment }) => ({
        ...comment,
        canDelete:
          Boolean(user.admin) ||
          user.id === comment.uid ||
          (role === 'owner' && Boolean(formerMember))
      }));
  }
  function requireThread(release, commentId) {
    const thread = s.one(
      'SELECT id,uid,board,body FROM comments WHERE release=? AND id=?',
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
    const release = c.readRelease(req, req.params.id);
    const { row } = release;
    const comments = readComments(req.user, release);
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
        const lastSeen = reads.get(thread.id) ?? -1;
        thread.isRead = lastSeen >= (thread.replies.at(-1)?.id ?? 0);
      }
    }
    res.set('Cache-Control', 'private, no-store');
    res.json(comments);
  });
  app.post('/api/releases/:id/comments/:commentId/replies', (req, res) => {
    const id = s.transaction(() => {
      const release = c.release(req, req.params.id, 'comment');
      const thread = requireThread(release, req.params.commentId);
      const body = text(req.body?.body, '回复内容', 1500);
      const parentReply = req.body?.parentReply ?? null;
      const parent =
        parentReply === null
          ? thread
          : Number.isSafeInteger(parentReply) &&
            s.one(
              'SELECT uid FROM comment_replies WHERE comment=? AND id=?',
              thread.id,
              parentReply
            );
      if (!parent) reject(400, '当前评论中没有这条回复');
      const created = new Date().toISOString();
      const id = s.insert(
        'INSERT INTO comment_replies(comment,uid,body,created,parentReply) VALUES(?,?,?,?,?)',
        thread.id,
        req.user.id,
        body,
        created,
        parentReply
      );
      // Replying in an open thread preserves the sender's explicit read state.
      s.run(
        `UPDATE comment_reads SET lastReply=? WHERE comment=? AND uid=? AND lastReply>=
        (SELECT coalesce(max(id),0) FROM comment_replies WHERE comment=? AND id<?)`,
        id,
        thread.id,
        req.user.id,
        thread.id,
        id
      );
      notifyCommentMembers(
        s,
        release,
        thread.board,
        req.user.id,
        body,
        `comment:${thread.id}:reply:${id}`,
        created,
        parent.uid
      );
      notifyComments(release.id);
      return id;
    });
    res.status(201).json({ id });
  });
  app.get('/api/releases/:id/comments/:commentId/notify', (req, res) => {
    const { row } = c.readRelease(req, req.params.id, 'comment');
    const thread = requireThread(row, req.params.commentId);
    const recipients = s.all(
      `SELECT u.id,u.name,max(n.sender=?) AS sentByMe FROM design_updates n
       JOIN design_recipients r USING(job) JOIN users u ON u.id=r.uid
       WHERE n.release=? AND n.job GLOB ? GROUP BY u.id ORDER BY u.name,u.id`,
      req.user.id,
      row.id,
      `comment:${thread.id}:notify:*`
    );
    res.set('Cache-Control', 'private, no-store').json(recipients);
  });
  app.post('/api/releases/:id/comments/:commentId/notify', (req, res) => {
    const sent = s.transaction(() => {
      const { row, doc } = c.readRelease(req, req.params.id, 'comment');
      const thread = requireThread(row, req.params.commentId);
      const available = new Set(
        s
          .all(
            `SELECT m.uid FROM members m JOIN users u ON u.id=m.uid
        WHERE m.pid=? AND m.uid<>? AND u.removed=0`,
            doc.pid,
            req.user.id
          )
          .map((m) => m.uid)
      );
      const selection = req.body?.recipients;
      if (selection !== 'all' && !Array.isArray(selection)) reject(400, '请选择通知成员');
      const recipients = selection === 'all' ? available : new Set(selection);
      if (!recipients.size) reject(400, '请选择其他项目成员');
      const created = new Date().toISOString();
      let count = 0;
      for (const uid of recipients) {
        if (!available.has(uid)) reject(400, '收件人已不在当前项目，请重新选择');
        const job = `comment:${thread.id}:notify:${req.user.id}:${uid}`;
        count += sendCommentNotification(
          s,
          row,
          thread.board,
          req.user.id,
          thread.body,
          job,
          created,
          [uid]
        );
      }
      return count;
    });
    res.json({ sent });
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
  app.patch('/api/releases/:id/comments/:commentId', (req, res) => {
    s.transaction(() => {
      const release = c.release(req, req.params.id, 'comment');
      const comment = s.one(
        'SELECT * FROM comments WHERE release=? AND id=?',
        release.id,
        req.params.commentId
      );
      if (!comment) reject(404, '当前交付中没有此评论');
      if (comment.uid !== req.user.id) reject(403, '只能编辑自己的评论');
      const body = text(req.body?.body, '评论内容', 1500);
      if (body === comment.body) return;
      if (req.body.previous !== undefined && req.body.previous !== comment.body)
        reject(409, '评论已在其他窗口修改，请重新打开编辑');
      s.run('UPDATE comments SET body=? WHERE id=?', body, comment.id);
      const job = `comment:${comment.id}`;
      s.run('UPDATE board_notifications SET note=? WHERE job GLOB ?', body, job + ':notify:*');
      if (
        req.body.notifyMentions === false &&
        !s.one('SELECT 1 FROM design_updates WHERE job=?', job)
      )
        return;
      // Rebuild active mentions, retaining each recipient's decision to dismiss this comment.
      s.run('DELETE FROM design_recipients WHERE job=? AND dismissed=0', job);
      s.run(
        `DELETE FROM design_updates WHERE job=? AND NOT EXISTS (
        SELECT 1 FROM design_recipients WHERE job=design_updates.job)`,
        job
      );
      notifyCommentMembers(s, release, comment.board, comment.uid, body, job, comment.created);
    });
    res.json({ ok: true });
  });
  app.delete('/api/releases/:id/comments/:commentId', (req, res) => {
    s.transaction(() => {
      const release = c.readRelease(req, req.params.id);
      const [comment] = readComments(req.user, release, req.params.commentId);
      if (!comment) reject(404, '当前交付中没有此评论');
      if (!comment.canDelete) reject(403, '当前账号没有删除此评论的权限');
      const job = `comment:${comment.id}`;
      s.run('DELETE FROM design_updates WHERE job=? OR job GLOB ?', job, job + ':*');
      s.run('DELETE FROM comments WHERE id=?', comment.id);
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
      if (req.body.notifyMentions !== false)
        notifyCommentMembers(s, row, board.id, req.user.id, body, `comment:${id}`, created);
      return id;
    });
    res.status(201).json({ id });
  });
}
