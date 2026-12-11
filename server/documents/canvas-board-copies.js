import { canvasBoards } from './canvas-boards.js';
import { createDocument, documentSelect } from './documents.js';
import { importGroup } from './groups.js';
import { reject } from '../infra/storage.js';
import { fillLegacyBoardFrames } from '../releases/partial-boards.js';
import { recordStorageWrites } from '../releases/storage-usage.js';

function copyName(name, used) {
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? ' 副本' : ` 副本 ${index}`;
    const candidate =
      name
        .slice(0, 120 - suffix.length)
        .replace(/[\uD800-\uDBFF]$/, '')
        .trimEnd() + suffix;
    const normalized = candidate.toLowerCase();
    if (!used.has(normalized)) {
      used.add(normalized);
      return candidate;
    }
  }
}

function sourceSnapshots(s, c, req, pid, ids) {
  const snapshots = new Map();
  const boards = new Map();
  // Upload-capable users see the latest release, including its draft.
  const documents = s.all(
    `SELECT d.id AS doc,json_group_array(json_array(a.id,a.key)) AS selection,
      (SELECT id FROM releases WHERE doc=d.id ORDER BY number DESC LIMIT 1) AS head
     FROM json_each(?) selected JOIN assets a ON a.id=selected.value JOIN documents d ON d.id=a.doc
     WHERE a.kind='board' AND d.pid=? GROUP BY d.id`,
    JSON.stringify(ids),
    pid
  );
  for (const { doc, selection, head } of documents) {
    if (!head) reject(404, '当前版本没有此画板');
    const row = c.release(req, head);
    const selected = new Map(JSON.parse(selection));
    const byKey = new Map();
    const items = [];
    for (const board of row.items) {
      if (board.kind !== 'board' || !selected.has(board.id)) continue;
      board.key ??= selected.get(board.id);
      if (byKey.has(board.key)) reject(409, '源画板标识重复，无法确定切图归属');
      const source = { doc, board, slices: [] };
      byKey.set(board.key, source);
      boards.set(board.id, source);
      items.push(board);
    }
    for (const item of row.items) {
      if (item.kind === 'archive' || item.kind === 'source') items.push(item);
      if (item.kind !== 'slice' || !byKey.has(item.board)) continue;
      if (item.key == null)
        item.key = s.one(
          "SELECT key FROM assets WHERE id=? AND doc=? AND kind='slice'",
          item.id,
          doc
        )?.key;
      byKey.get(item.board).slices.push(item);
      items.push(item);
    }
    snapshots.set(doc, { id: head, revision: row.revision, items });
  }
  if (boards.size !== ids.length) reject(404, '所选画板不在本项目当前版本中');
  return { snapshots, boards };
}

function projectNames(s, pid, groupId, role, uid, sources) {
  const used = new Set();
  const names = new Map();
  for (const doc of s.all(documentSelect + ' WHERE d.pid=?', pid)) {
    if (doc.groupId === groupId) used.add(doc.name.toLowerCase());
    const head = s.one(
      'SELECT id,revision FROM releases WHERE doc=? ORDER BY number DESC LIMIT 1',
      doc.id
    );
    const snapshot = sources.snapshots.get(doc.id);
    if (snapshot && (snapshot.id !== head?.id || snapshot.revision !== head.revision))
      reject(409, '源画板版本已更新，请重试粘贴');
    if (!head) continue;
    for (const board of canvasBoards(s, head.id, doc, role, uid)) {
      if (board.groupIds.includes(groupId)) used.add(board.name.toLowerCase());
      if (sources.boards.has(board.id)) names.set(board.id, board.name);
    }
  }
  if (names.size !== sources.boards.size) reject(404, '源画板已移除');
  return { names, used };
}

function copyBoard(s, c, pid, uid, groupId, name, source) {
  const { board, slices } = source;
  const doc = createDocument(s, pid, name, groupId, uid);
  const note = '复制画板';
  const copy = (item) => {
    const version = s.one(
      `SELECT v.hash FROM versions v JOIN assets a ON a.id=v.asset
       WHERE v.id=? AND a.id=? AND a.doc=? AND a.kind=?`,
      item.version,
      item.id,
      source.doc,
      item.kind
    );
    if (!version || item.key == null) reject(409, '源画板素材版本不匹配，请刷新后重试');
    return { ...item, ...c.version(doc, item.kind, item.key, version.hash, uid, note) };
  };
  // Layer IDs, sliceKey, slice.board and pack descriptors are local to this snapshot.
  // Keep those links intact; only database asset/version identities must be new.
  const newBoard = { ...copy(board), name };
  s.run(
    `INSERT INTO board_inspection_styles(version,layerDigest,exportHash,styles)
     SELECT ?,layerDigest,exportHash,styles FROM board_inspection_styles WHERE version=?`,
    newBoard.version,
    board.version
  );
  const items = [newBoard];
  for (const item of slices) {
    const slice = copy(item);
    if (slice.boardName !== undefined) slice.boardName = name;
    items.push(slice);
  }
  const release = c.draft(doc, null, items, uid, note);
  recordStorageWrites(s, release.id, new Map(), false);
  return { sourceId: board.id, id: newBoard.id, doc, release: release.id, name, groupId };
}

export function installCanvasBoardCopies(app, s, c, access) {
  s.run(`CREATE TABLE IF NOT EXISTS canvas_board_copy_requests(
    pid INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE, uid INTEGER NOT NULL REFERENCES users,
    requestKey TEXT NOT NULL, payload TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(pid,uid,requestKey))`);
  app.post('/api/projects/:pid/canvas-board-copies', async (req, res) => {
    const pid = Number(req.params.pid),
      uid = req.user.id;
    const { ids, groupId, requestId } = req.body ?? {};
    const authorize = () => {
      const role = access(req, pid, 'upload');
      if (groupId !== null && !(Number.isSafeInteger(groupId) && groupId > 0))
        reject(400, '请选择有效目标分组');
      importGroup(s, pid, { groupId }, uid, role);
      return role;
    };
    const initialRole = authorize();
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      !ids.every((id) => Number.isSafeInteger(id) && id > 0) ||
      new Set(ids).size !== ids.length
    )
      reject(400, '请选择有效且不重复的画板');
    const key = req.get('Idempotency-Key') ?? requestId;
    if (
      key !== undefined &&
      (typeof key !== 'string' ||
        !/^[\w.:-]{1,128}$/.test(key) ||
        (requestId !== undefined && key !== requestId))
    )
      reject(400, '粘贴请求标识无效');
    const payload = JSON.stringify([groupId, ids]);
    function replay(role) {
      if (!key) return null;
      const prior = s.one(
        'SELECT payload,result FROM canvas_board_copy_requests WHERE pid=? AND uid=? AND requestKey=?',
        pid,
        uid,
        key
      );
      if (!prior) return null;
      if (prior.payload !== payload) reject(409, '相同粘贴请求标识不能用于不同画板或分组');
      const response = JSON.parse(prior.result);
      for (const board of response.boards) {
        const doc = s.one(documentSelect + ' WHERE d.id=? AND d.pid=?', board.doc, pid);
        const head =
          doc && s.one('SELECT id FROM releases WHERE doc=? ORDER BY number DESC LIMIT 1', doc.id);
        if (!head || !canvasBoards(s, head.id, doc, role, uid).some((b) => b.id === board.id))
          reject(409, '此前粘贴的副本已移除，请刷新后重新复制');
      }
      return response;
    }
    const existing = replay(initialRole);
    if (existing) return res.json(existing);
    const sources = s.transaction(() => sourceSnapshots(s, c, req, pid, ids));
    // Older plugin archives may be the only record of slice marks. Read them outside the write lock.
    for (const row of sources.snapshots.values()) await fillLegacyBoardFrames(s, row.items);
    let status = 201;
    const result = s.transaction(() => {
      const role = authorize();
      const previous = replay(role);
      if (previous) {
        status = 200;
        return previous;
      }
      const { names, used } = projectNames(s, pid, groupId, role, uid, sources);
      const boards = ids.map((id) =>
        copyBoard(s, c, pid, uid, groupId, copyName(names.get(id), used), sources.boards.get(id))
      );
      const response = { ids: boards.map((b) => b.id), boards };
      if (key)
        s.run(
          'INSERT INTO canvas_board_copy_requests(pid,uid,requestKey,payload,result) VALUES(?,?,?,?,?)',
          pid,
          uid,
          key,
          payload,
          JSON.stringify(response)
        );
      return response;
    });
    res.status(status).json(result);
  });
}
