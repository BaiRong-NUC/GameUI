import { reject, text } from '../infra/storage.js';
import { itemFor } from '../releases/catalog.js';
import { fillLegacyBoardFrames } from '../releases/partial-boards.js';

export function installComments(app, s, c) {
  const canDeleteComment = (user, comment) => Boolean(user.admin) || user.id === comment.uid;
  app.get('/api/releases/:id/comments', (req, res) => {
    const row = c.release(req, req.params.id);
    const comments = s.all(
      'SELECT c.*,a.key AS boardKey,u.name author,u.removed AS authorRemoved FROM comments c JOIN assets a ON a.id=c.board JOIN users u ON u.id=c.uid WHERE release=? ORDER BY c.id',
      row.id
    );
    res.json(
      comments.map((comment) => ({ ...comment, canDelete: canDeleteComment(req.user, comment) }))
    );
  });
  app.delete('/api/releases/:id/comments/:commentId', (req, res) => {
    s.transaction(() => {
      const row = c.release(req, req.params.id);
      const comment = s.one(
        'SELECT uid FROM comments WHERE release=? AND id=?',
        row.id,
        req.params.commentId
      );
      if (!comment) reject(404, '当前交付中没有此评论');
      if (!canDeleteComment(req.user, comment)) reject(403, '当前账号没有删除此评论的权限');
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
        s.run("INSERT OR IGNORE INTO assets(doc,kind,key) VALUES(?,'board',?)", row.doc, board.key);
        board.id = s.one(
          "SELECT id FROM assets WHERE doc=? AND kind='board' AND key=?",
          row.doc,
          board.key
        ).id;
      }
      return s.insert(
        'INSERT INTO comments(release,board,uid,body,x,y,w,h,created) VALUES(?,?,?,?,?,?,?,?,?)',
        row.id,
        board.id,
        req.user.id,
        text(req.body.body, '标注内容', 1500),
        x,
        y,
        w,
        h,
        new Date().toISOString()
      );
    });
    res.status(201).json({ id });
  });
}
