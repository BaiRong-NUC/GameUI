import { randomBytes } from 'node:crypto';
import { digest, reject, text } from '../infra/storage.js';
import { canEditDocument, canManageDesign, documentSelect } from './documents.js';
import { importGroup } from './groups.js';
import { attachCanvasUndo } from './canvas-undo.js';

export function canvasBoardProjection(s, releaseId, doc, role, uid, restoreBatch) {
  const rows = s.all(
    `SELECT b.value->>'id' AS id,coalesce(b.value->>'key',a.key) AS key,
       EXISTS(SELECT 1 FROM comments c WHERE c.release=r.id AND c.board=b.value->>'id') AS hasComments,
       coalesce(m.name,b.value->>'name') AS name,b.value->>'width' AS width,b.value->>'height' AS height,
       b.value->>'x' AS originX,b.value->>'y' AS originY,
       coalesce(l.sourceId, CASE WHEN b.value->>'sourceUnverified' IS NOT 1 THEN (SELECT a.value->>'documentId' FROM json_each(r.items) a WHERE a.value->>'kind'='archive' LIMIT 1) END) AS sourceDocument,
       CASE WHEN l.sourceId IS NOT NULL OR b.value->>'sourceUnverified' IS NOT 1 THEN (SELECT a.value->>'name' FROM json_each(r.items) a WHERE a.value->>'kind'='archive' AND a.value->>'documentId' IS NOT NULL LIMIT 1) END AS sourceArchive,
       l.layerKey AS sourceLayer,p.x,p.y,coalesce(m.hidden,0) AS hidden,coalesce(m.inheritGroup,1) AS inheritGroup,t.batchHash,
       (SELECT json_group_array(g.groupId ORDER BY g.groupId) FROM canvas_board_groups g WHERE g.asset=m.asset) AS groupsJson,
       (SELECT json_group_object(coalesce(o.groupId,'none'),o.position) FROM canvas_board_order o
         WHERE o.doc=r.doc AND o.boardKey=coalesce(b.value->>'key',a.key)) AS orderJson
     FROM releases r,json_each(r.items) b
     LEFT JOIN assets a ON a.id=b.value->>'id'
     LEFT JOIN photoshop_board_links l ON l.doc=r.doc AND l.boardKey=coalesce(b.value->>'key',a.key)
     LEFT JOIN board_positions p ON p.asset=b.value->>'id'
     LEFT JOIN canvas_board_metadata m ON m.doc=r.doc AND m.boardKey=coalesce(b.value->>'key',a.key)
     LEFT JOIN canvas_board_deletions t ON t.asset=m.asset
     WHERE r.id=? AND r.doc=? AND b.value->>'kind'='board'`,
    releaseId,
    doc.id
  );
  const canEdit = canEditDocument(role, uid, doc);
  const canDelete = canEdit && canManageDesign(role, uid, doc.creatorId);
  const boards = [];
  let hasHiddenBoards = false;
  for (const { hidden, inheritGroup, groupsJson, orderJson, batchHash, ...board } of rows) {
    if (hidden) {
      hasHiddenBoards = true;
      if (!restoreBatch || batchHash !== restoreBatch) continue;
    } else if (restoreBatch) continue;
    const groups = new Set(inheritGroup ? [doc.groupId] : []);
    for (const id of JSON.parse(groupsJson)) groups.add(id);
    const groupIds = groups.size ? [...groups] : [null];
    if (orderJson !== '{}') board.orderByGroup = JSON.parse(orderJson);
    const state = [releaseId, board.id, board.name, inheritGroup, groupIds];
    // After undo, an old optimistic delete must not hide the board again.
    if (batchHash) state.push(batchHash);
    const stateToken = digest(JSON.stringify(state));
    boards.push({ ...board, groupIds, canEdit, canDelete, stateToken });
  }
  return { boards, hasHiddenBoards };
}

export function canvasBoards(s, releaseId, doc, role, uid) {
  return canvasBoardProjection(s, releaseId, doc, role, uid).boards;
}

function addGroup(s, asset, groupId) {
  s.run('INSERT OR IGNORE INTO canvas_board_groups(asset,groupId) VALUES(?,?)', asset, groupId);
}

// Commands take the current asset ID. Anchor metadata to the first managed asset,
// resolving subsequent snapshots of the same document/layer to that same row.
function metadataAsset(s, asset, doc, key) {
  s.run(
    `INSERT INTO canvas_board_metadata(asset,doc,boardKey) VALUES(?,?,?)
    ON CONFLICT(doc,boardKey) DO NOTHING`,
    asset,
    doc,
    key
  );
  return s.one('SELECT asset FROM canvas_board_metadata WHERE doc=? AND boardKey=?', doc, key)
    .asset;
}

// The caller owns the transaction and validates destination groups in the target project.
export function setCanvasBoardGroups(s, asset, groupIds, currentBoard) {
  const entry =
    currentBoard ??
    s.one(
      `SELECT a.doc,coalesce((SELECT b.value->>'key' FROM json_each((SELECT items FROM releases
    WHERE doc=a.doc ORDER BY number DESC LIMIT 1)) b WHERE b.value->>'kind'='board' AND b.value->>'id'=a.id),a.key) AS key
    FROM assets a WHERE a.id=? AND a.kind='board'`,
      asset
    );
  if (!entry) reject(404, '画板不存在');
  const anchor = metadataAsset(s, asset, entry.doc, entry.key);
  s.run('UPDATE canvas_board_metadata SET inheritGroup=0 WHERE asset=?', anchor);
  s.run('DELETE FROM canvas_board_groups WHERE asset=?', anchor);
  for (const groupId of groupIds) addGroup(s, anchor, groupId);
}

const expiredUndo = '此次删除已失效或已撤销，请刷新画布';

export function currentSelection(s, pid, ids, role, uid, action, restoreBatch) {
  const docs = s.all(
    `SELECT d.*,(SELECT r.id FROM releases r WHERE r.doc=d.id ORDER BY number DESC LIMIT 1) AS head
    FROM (${documentSelect} WHERE d.pid=? AND d.id IN (
      SELECT a.doc FROM json_each(?) i JOIN assets a ON a.id=i.value WHERE a.kind='board')) d`,
    pid,
    JSON.stringify([...ids])
  );
  const selected = [];
  for (const doc of docs) {
    for (const board of canvasBoardProjection(s, doc.head, doc, role, uid, restoreBatch).boards) {
      if (!ids.has(board.id)) continue;
      if (!(action === 'delete' || action === 'restore' ? board.canDelete : board.canEdit))
        reject(403, '没有操作所选画板的权限');
      selected.push({ ...board, doc: doc.id });
    }
  }
  if (selected.length !== ids.size) {
    if (restoreBatch) reject(409, expiredUndo);
    reject(404, '所选画板已移除或不在本项目当前版本中');
  }
  return selected;
}

// The caller resolves the current, authorized selection inside the same transaction.
export function hideCanvasBoards(s, pid, uid, boards) {
  const undoToken = randomBytes(32).toString('hex');
  const batchHash = digest(undoToken);
  for (const board of boards) {
    const asset = metadataAsset(s, board.id, board.doc, board.key);
    s.run('UPDATE canvas_board_metadata SET hidden=1 WHERE asset=?', asset);
    s.run(
      `INSERT INTO canvas_board_deletions(asset,board,pid,actor,batchHash,batchSize) VALUES(?,?,?,?,?,?)
       ON CONFLICT(asset) DO UPDATE SET board=excluded.board,pid=excluded.pid,actor=excluded.actor,
       batchHash=excluded.batchHash,batchSize=excluded.batchSize`,
      asset,
      board.id,
      pid,
      uid,
      batchHash,
      boards.length
    );
  }
  return { updated: boards.length, undoToken };
}

function restoreBoards(s, pid, uid, role, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) reject(400, '撤销凭据无效');
  const hash = digest(token);
  if (
    s.one(
      `SELECT 1 FROM canvas_undo_targets t JOIN canvas_undo_pages p ON p.id=t.page
    WHERE t.batch=? AND p.expires<=?`,
      hash,
      Date.now()
    )
  )
    reject(409, expiredUndo);
  const batch = s.all(
    'SELECT board,batchSize FROM canvas_board_deletions WHERE batchHash=? AND pid=? AND actor=?',
    hash,
    pid,
    uid
  );
  if (!batch.length || batch.length !== batch[0].batchSize) reject(409, expiredUndo);
  currentSelection(s, pid, new Set(batch.map((entry) => entry.board)), role, uid, 'restore', hash);
  s.run(
    `UPDATE canvas_board_metadata SET hidden=0 WHERE asset IN (
    SELECT asset FROM canvas_board_deletions WHERE batchHash=? AND pid=? AND actor=?)`,
    hash,
    pid,
    uid
  );
  // Consume the grant and retain its generation for optimistic concurrency checks.
  s.run(
    'UPDATE canvas_board_deletions SET actor=NULL WHERE batchHash=? AND pid=? AND actor=?',
    hash,
    pid,
    uid
  );
  return { updated: batch.length };
}

export function installCanvasBoards(app, s, access) {
  s.run(`CREATE TABLE IF NOT EXISTS canvas_board_metadata (
    asset INTEGER PRIMARY KEY, doc INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    boardKey TEXT NOT NULL, name TEXT, hidden INTEGER NOT NULL DEFAULT 0,
    inheritGroup INTEGER NOT NULL DEFAULT 1, UNIQUE(doc,boardKey))`);
  s.run(`CREATE TABLE IF NOT EXISTS canvas_board_groups (
    asset INTEGER NOT NULL REFERENCES canvas_board_metadata(asset) ON DELETE CASCADE,
    groupId INTEGER REFERENCES document_groups(id) ON DELETE CASCADE, UNIQUE(asset,groupId))`);
  s.run(
    'CREATE UNIQUE INDEX IF NOT EXISTS canvas_board_ungrouped ON canvas_board_groups(asset) WHERE groupId IS NULL'
  );
  // Pre-existing hidden boards have no deletion grant. At most one record is retained per board.
  s.run(`CREATE TABLE IF NOT EXISTS canvas_board_deletions (
    asset INTEGER PRIMARY KEY REFERENCES canvas_board_metadata(asset) ON DELETE CASCADE,
    board INTEGER NOT NULL, pid INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    actor INTEGER REFERENCES users(id) ON DELETE SET NULL, batchHash TEXT NOT NULL, batchSize INTEGER NOT NULL)`);
  s.run(
    'CREATE INDEX IF NOT EXISTS canvas_board_deletions_by_batch ON canvas_board_deletions(batchHash)'
  );

  app.put('/api/projects/:pid/canvas-boards', (req, res) => {
    const { ids, action, name, groupId, newGroupName, expected } = req.body ?? {};
    if (action === 'restore') {
      const pid = Number(req.params.pid);
      const result = s.transaction(() =>
        restoreBoards(s, pid, req.user.id, access(req, pid, 'upload'), req.body.undoToken)
      );
      return res.json(result);
    }
    const positiveId = (id) => Number.isSafeInteger(id) && id > 0;
    if (!Array.isArray(ids) || !ids.length || !ids.every(positiveId))
      reject(400, '请选择有效的画板');
    if (!['rename', 'move', 'add', 'delete'].includes(action)) reject(400, '画板操作无效');
    if (
      expected !== undefined &&
      (!expected ||
        typeof expected !== 'object' ||
        Array.isArray(expected) ||
        !ids.every((id) => typeof expected[id] === 'string'))
    )
      reject(400, '画板状态校验参数无效');
    const boardName = action === 'rename' ? text(name, '画板名称') : null;
    const grouping = action === 'move' || action === 'add';
    if (
      grouping &&
      ((groupId === undefined) === (newGroupName === undefined) ||
        (groupId !== undefined && groupId !== null && !positiveId(groupId)))
    )
      reject(400, '请选择一个有效的目标分组');
    const result = s.transaction(() => {
      const pid = Number(req.params.pid);
      const role = access(req, pid, 'upload');
      const uid = req.user.id;
      const boards = currentSelection(s, pid, new Set(ids), role, uid, action);
      if (expected && boards.some((board) => expected[board.id] !== board.stateToken))
        reject(409, '所选画板已更新，请刷新后重试');
      if (action === 'delete') {
        const result = hideCanvasBoards(s, pid, uid, boards);
        if (req.body.page !== undefined)
          attachCanvasUndo(s, req.body.page, pid, uid, result.undoToken, boards);
        return result;
      }
      const target = grouping
        ? importGroup(s, pid, { groupId, groupName: newGroupName }, uid, role)
        : null;
      for (const board of boards) {
        if (action === 'move') {
          setCanvasBoardGroups(s, board.id, [target], board);
          continue;
        }
        if (action === 'add' && board.groupIds.includes(target)) continue;
        const asset = metadataAsset(s, board.id, board.doc, board.key);
        if (action === 'rename') {
          s.run('UPDATE canvas_board_metadata SET name=? WHERE asset=?', boardName, asset);
        } else {
          // A previously removed explicit group can leave a board implicitly ungrouped.
          if (board.groupIds.includes(null))
            s.run(
              `INSERT OR IGNORE INTO canvas_board_groups(asset,groupId)
              SELECT asset,NULL FROM canvas_board_metadata WHERE asset=? AND inheritGroup=0`,
              asset
            );
          addGroup(s, asset, target);
        }
      }
      return {
        updated: boards.length,
        ...(grouping && { groupId: target })
      };
    });
    if (action === 'delete') res.set('Cache-Control', 'no-store');
    res.json(result);
  });
}
