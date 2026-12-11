import { digest } from '../infra/storage.js';

// A partial upload can change layer metadata while reusing the same preview version.
export function inspectionStyles(s, items) {
  const boards = items.filter((item) => item.kind === 'board' && item.layers?.length);
  if (!boards.length) return;
  const cached = s.all(
    'SELECT version,layerDigest,styles FROM board_inspection_styles WHERE version IN (SELECT value FROM json_each(?))',
    JSON.stringify(boards.map((board) => board.version))
  );
  if (!cached.length) return;
  const byVersion = new Map(boards.map((board) => [board.version, board]));
  const result = {};
  for (const row of cached) {
    const board = byVersion.get(row.version);
    if (digest(JSON.stringify(board.layers)) === row.layerDigest)
      result[board.id] = Object.fromEntries(JSON.parse(row.styles).map((p) => [p.layerId, p]));
  }
  return result;
}
