import { sortBoardRows } from '../../public/shared/board-order.js';
import { reject } from '../infra/storage.js';
import { canvasBoards } from './canvas-boards.js';
import { documentSelect } from './documents.js';

// A board can inherit its document's group, belong to several groups explicitly,
// or fall back to ungrouped after a folder is removed. Use the canvas projection
// for final membership, visibility and edit rights.
function folderRows(s, pid, groupId, role, uid) {
  const docs = s.all(
    `SELECT d.*,(SELECT id FROM releases WHERE doc=d.id ORDER BY number DESC LIMIT 1) AS head
     FROM (${documentSelect} WHERE d.pid=? AND (d.groupId IS ? OR EXISTS (
       SELECT 1 FROM canvas_board_metadata m LEFT JOIN canvas_board_groups g ON g.asset=m.asset
       WHERE m.doc=d.id AND g.groupId IS ?))) d ORDER BY d.name COLLATE NOCASE,d.id`,
    pid,
    groupId,
    groupId
  );
  const rows = [];
  for (const doc of docs) {
    for (const board of canvasBoards(s, doc.head, doc, role, uid)) {
      if (board.groupIds.includes(groupId)) rows.push({ doc: doc.id, board });
    }
  }
  return sortBoardRows(rows, groupId);
}

export function installBoardOrder(app, s, access) {
  s.run(`CREATE TABLE IF NOT EXISTS canvas_board_order (
    doc INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, boardKey TEXT NOT NULL,
    groupId INTEGER REFERENCES document_groups(id) ON DELETE CASCADE, position INTEGER NOT NULL)`);
  s.run(`CREATE UNIQUE INDEX IF NOT EXISTS canvas_board_order_key
    ON canvas_board_order(doc,boardKey,coalesce(groupId,0))`);

  app.put('/api/projects/:pid/board-order', (req, res) => {
    const pid = Number(req.params.pid);
    const { groupId, id, targetId, after } = req.body ?? {};
    const validId = (value) => Number.isSafeInteger(value) && value > 0;
    if (groupId !== null && !validId(groupId)) reject(400, '分组无效');
    if (!validId(id) || !validId(targetId) || id === targetId || typeof after !== 'boolean')
      reject(400, '画板排序位置无效');
    const ids = s.transaction(() => {
      const role = access(req, pid, 'upload');
      const rows = folderRows(s, pid, groupId, role, req.user.id);
      const source = rows.find((row) => row.board.id === id);
      const target = rows.find((row) => row.board.id === targetId);
      if (!source || !target) reject(409, '分组内的画板已变化，请重新排序');
      if (!source.board.canEdit) reject(403, '没有编辑此画板的权限');

      // Move only the editable source against the latest order, including rows
      // hidden by a search or creator filter in the requesting browser.
      rows.splice(rows.indexOf(source), 1);
      rows.splice(rows.indexOf(target) + Number(after), 0, source);
      s.run(
        `DELETE FROM canvas_board_order WHERE groupId IS ?
          AND doc IN (SELECT id FROM documents WHERE pid=?)`,
        groupId,
        pid
      );
      s.run(
        `INSERT INTO canvas_board_order(doc,boardKey,groupId,position)
         SELECT value->>0,value->>1,?,key FROM json_each(?)`,
        groupId,
        JSON.stringify(rows.map(({ doc, board }) => [doc, board.key]))
      );
      return rows.map(({ board }) => board.id);
    });
    res.json({ ids });
  });
}
