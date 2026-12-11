import { digest, reject } from '../infra/storage.js';
import { saveDraft } from '../imports/edit-draft.js';
import { collect, removeDocument, removeRelease } from '../releases/release-removal.js';
import { recordStorageWrites } from '../releases/storage-usage.js';

const offlineGrace = 10 * 60_000;
const reloadGrace = 60_000;

function pageKey(value) {
  if (
    typeof value?.id !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.id) ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 1
  )
    reject(400, '画布会话无效');
  return digest(value.id);
}

export function attachCanvasUndo(s, page, pid, uid, token, boards) {
  const id = pageKey(page);
  if (
    !s.one(
      `SELECT 1 FROM canvas_undo_pages WHERE id=? AND pid=? AND uid=? AND generation=? AND closing=0 AND expires>?`,
      id,
      pid,
      uid,
      page.generation,
      Date.now()
    )
  )
    reject(409, '画布会话已结束，请重试');
  const batch = digest(token);
  for (const board of boards) {
    const linked = s.run(
      `INSERT INTO canvas_undo_targets(page,batch,asset,release,version)
      SELECT ?,t.batchHash,t.asset,r.id,i.value->>'version' FROM canvas_board_deletions t
      JOIN releases r ON r.id=(SELECT id FROM releases WHERE doc=? ORDER BY number DESC LIMIT 1)
      JOIN json_each(r.items) i ON i.value->>'id'=t.board WHERE t.batchHash=? AND t.board=?`,
      id,
      board.doc,
      batch,
      board.id
    );
    if (linked.changes !== 1) reject(409, '画板版本已更新，请刷新后重试');
  }
}

// Only the draft selected at deletion may change. Published and superseded snapshots
// keep their references, including source archives shared with surviving boards.
function pruneDraft(s, release, targets) {
  const row = s.one(
    `SELECT * FROM releases WHERE id=? AND confirmed IS NULL AND NOT EXISTS
    (SELECT 1 FROM releases newer WHERE newer.doc=releases.doc AND newer.number>releases.number)`,
    release
  );
  if (!row) return;
  const items = JSON.parse(row.items);
  const versions = new Map(targets.map((t) => [t.board, t.version]));
  const removed = items.filter((i) => i.kind === 'board' && versions.get(i.id) === i.version);
  if (!removed.length) return;
  const keys = new Set(
    removed.map((i) => String(i.key ?? s.one('SELECT key FROM assets WHERE id=?', i.id).key))
  );
  const remaining = items.filter(
    (i) => !removed.includes(i) && !(i.kind === 'slice' && keys.has(String(i.board)))
  );
  if (remaining.every((i) => i.kind === 'archive' || i.kind === 'source')) {
    if (!s.one('SELECT 1 FROM releases WHERE doc=? AND id<>?', row.doc, row.id))
      removeDocument(s, row.doc);
    else removeRelease(s, { id: row.id, items });
  } else {
    for (const board of removed)
      s.run('DELETE FROM comments WHERE release=? AND board=?', row.id, board.id);
    saveDraft(s, row, row.note, remaining);
    recordStorageWrites(s, row.id, new Map(), true);
  }
}

function finishPage(s, id) {
  const targets = s.all(
    `SELECT t.release,t.version,d.board,t.batch FROM canvas_undo_targets t
    JOIN canvas_board_deletions d ON d.asset=t.asset AND d.batchHash=t.batch
    JOIN canvas_board_metadata m ON m.asset=t.asset AND m.hidden=1 WHERE t.page=?`,
    id
  );
  for (const [release, boards] of Map.groupBy(targets, (t) => t.release))
    pruneDraft(s, release, boards);
  s.run(
    `UPDATE canvas_board_deletions SET batchHash='' WHERE actor IS NOT NULL AND batchHash IN
    (SELECT batch FROM canvas_undo_targets WHERE page=?)`,
    id
  );
  s.run('DELETE FROM canvas_undo_pages WHERE id=?', id);
}

export function installCanvasUndo(app, s, access) {
  s.run(`CREATE TABLE IF NOT EXISTS canvas_undo_pages(id TEXT PRIMARY KEY, pid INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE,
    uid INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, generation INTEGER NOT NULL, closing INTEGER NOT NULL, expires INTEGER NOT NULL)`);
  s.run('CREATE INDEX IF NOT EXISTS canvas_undo_expiry ON canvas_undo_pages(expires)');
  s.run(`CREATE TABLE IF NOT EXISTS canvas_undo_targets(page TEXT NOT NULL REFERENCES canvas_undo_pages ON DELETE CASCADE,
    batch TEXT NOT NULL, asset INTEGER NOT NULL REFERENCES canvas_board_deletions ON DELETE CASCADE, release INTEGER NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(batch,asset))`);
  s.run('CREATE INDEX IF NOT EXISTS canvas_undo_targets_by_page ON canvas_undo_targets(page)');
  app.post('/api/projects/:pid/canvas-undo', (req, res) => {
    const pid = Number(req.params.pid),
      uid = req.user.id;
    const { page, action } = req.body ?? {};
    const id = pageKey(page);
    const now = Date.now();
    const finished = s.transaction(() => {
      const current = s.one('SELECT * FROM canvas_undo_pages WHERE id=?', id);
      if (action === 'open') {
        access(req, pid, 'upload');
        if (page.generation !== 1 || current) reject(409, '画布会话已存在');
        s.run(
          'INSERT INTO canvas_undo_pages VALUES(?,?,?,?,0,?)',
          id,
          pid,
          uid,
          1,
          now + offlineGrace
        );
        return;
      }
      if (!current || current.pid !== pid || current.uid !== uid || current.expires <= now)
        reject(409, '画布会话已结束');
      if (
        action === 'resume' &&
        (page.generation > current.generation ||
          (page.generation === current.generation && !current.closing))
      ) {
        s.run(
          'UPDATE canvas_undo_pages SET generation=?,closing=0,expires=? WHERE id=?',
          page.generation,
          now + offlineGrace,
          id
        );
        return;
      }
      if (page.generation !== current.generation) reject(409, '画布页面已更新');
      if (action === 'leave') {
        finishPage(s, id);
        return true;
      }
      if (action === 'pause') {
        s.run(
          'UPDATE canvas_undo_pages SET closing=1,expires=min(expires,?) WHERE id=?',
          now + reloadGrace,
          id
        );
      } else if (action === 'heartbeat' && !current.closing) {
        s.run('UPDATE canvas_undo_pages SET expires=? WHERE id=?', now + offlineGrace, id);
      } else reject(409, '画布会话已结束');
    });
    if (finished) collect(s);
    res.json({ ok: true });
  });
  const sweep = () => {
    try {
      for (const { id } of s.all('SELECT id FROM canvas_undo_pages WHERE expires<=?', Date.now())) {
        try {
          s.transaction(() => {
            if (s.one('SELECT 1 FROM canvas_undo_pages WHERE id=? AND expires<=?', id, Date.now()))
              finishPage(s, id);
          });
        } catch (error) {
          console.error('画布会话回收等待重试', error);
        }
      }
      collect(s);
    } catch (error) {
      console.error('画布文件回收等待重试', error);
    }
  };
  const timer = setInterval(sweep, 5000);
  timer.unref();
  sweep();
  return () => clearInterval(timer);
}
