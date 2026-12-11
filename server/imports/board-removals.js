import { createHmac, randomBytes } from 'node:crypto';
import { currentSelection, hideCanvasBoards } from '../documents/canvas-boards.js';
import { canManageDesign } from '../documents/documents.js';
import { checkPluginDestination } from '../documents/groups.js';
import { openImage } from '../infra/image.js';
import { reject, text } from '../infra/storage.js';
import { sourceBoards } from './board-identity.js';

export function installBoardRemovals(app, s, access) {
  const secret = randomBytes(32);
  app.post('/api/projects/:pid/photoshop/removals', async (req, res) => {
    const pid = Number(req.params.pid),
      uid = req.user.id;
    const { completeInventory, layerKeys, groupId, token, ids } = req.body;
    if (
      completeInventory !== true ||
      !Array.isArray(layerKeys) ||
      !layerKeys.every((key) => typeof key === 'string' && /^\d{1,20}$/.test(key)) ||
      new Set(layerKeys).size !== layerKeys.length
    )
      reject(400, '同步移除画板需要本次 PSD 的完整画板清单');
    const sourceId = text(req.body.sourceId, 'PSD 文档标识', 256);
    const inventory = new Set([...layerKeys].sort());
    const folder = Number(groupId) || null;
    const review = s.transaction(() => {
      const role = access(req, pid, 'upload');
      checkPluginDestination(s, pid, { groupId }, uid);
      const missing = sourceBoards(s, pid, folder, uid).filter(
        (b) =>
          b.sourceId === sourceId && /^\d{1,20}$/.test(b.layerKey) && !inventory.has(b.layerKey)
      );
      // Several old deliveries may claim the same PS layer. Only act on a unique association.
      const byLayer = Map.groupBy(missing, (b) => b.layerKey);
      const records = new Map();
      for (const candidates of byLayer.values()) {
        const bound = candidates.filter((b) => b.bound);
        const choices = bound.length ? bound : candidates;
        const b = choices[0];
        if (
          choices.length === 1 &&
          b.hasPreview &&
          !b.hidden &&
          canManageDesign(role, uid, b.creatorId)
        )
          records.set(b.asset, b);
      }
      const boards = records.size
        ? currentSelection(s, pid, new Set(records.keys()), role, uid, 'delete').filter((b) =>
            b.groupIds.includes(folder)
          )
        : [];
      const rows = boards
        .map((board) => {
          const record = records.get(board.id);
          const renames = s.all(
            `SELECT n.beforeName,n.afterName FROM photoshop_board_renames n JOIN releases r ON r.id=n.release
          WHERE r.doc=? AND n.boardKey=? ORDER BY r.number`,
            board.doc,
            board.key
          );
          const names = renames
            .flatMap((r) => [r.beforeName, r.afterName])
            .concat(record.sourceName, board.name);
          return {
            asset: board.id,
            doc: board.doc,
            layerKey: record.layerKey,
            name: board.name,
            names: names.filter((n, i) => i === 0 || n !== names[i - 1]),
            version: record.version,
            head: record.head,
            revision: record.revision,
            state: board.stateToken
          };
        })
        .sort((a, b) => a.asset - b.asset);
      const expected = createHmac('sha256', secret)
        .update(JSON.stringify([uid, pid, folder, sourceId, [...inventory], rows]))
        .digest('hex');
      if (token === undefined && ids === undefined) return { token: expected, boards: rows };
      if (token !== expected) reject(409, '画板清单或网站版本已变化，请重新核对');
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        !ids.every((id) => Number.isSafeInteger(id) && records.has(id))
      )
        reject(400, '请选择本次核对中要移除的画板');
      const requested = new Set(ids);
      const selected = boards.filter((b) => requested.has(b.id));
      if (selected.length !== ids.length) reject(409, '所选画板已变化，请重新核对');
      return hideCanvasBoards(s, pid, uid, selected);
    });
    if (!review.boards) return res.json(review);
    for (const board of review.boards) {
      const version = s.one(
        'SELECT hash FROM versions WHERE id=? AND asset=?',
        board.version,
        board.asset
      );
      if (version) {
        const bytes = await openImage(s.blob(version.hash))
          .resize(112, 84, { fit: 'inside', withoutEnlargement: true })
          .png()
          .toBuffer();
        board.thumbnail = `data:image/png;base64,${bytes.toString('base64')}`;
      }
    }
    res.json(review);
  });
}
