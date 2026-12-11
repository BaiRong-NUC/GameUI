import { apiUrl, el, image } from '../shared/ui.js';
export const kindName = { board: '画板', slice: '切图', source: '源稿', archive: '交付包' };
export function sliceBoards(items) {
  const boards = new Map(items.filter((i) => i.kind === 'board').map((b) => [b.key, b]));
  for (const item of items) {
    if (item.kind !== 'slice') continue;
    if (!boards.has(item.board))
      boards.set(item.board, {
        id: `slices:${item.board}`,
        key: item.board,
        name: item.boardName || `画板 ${item.board}`,
        partial: true,
        ...(item.designScale && { designScale: item.designScale }),
        width: 1,
        height: 1
      });
    const board = boards.get(item.board);
    if (board.partial) {
      if (!item.hidden) board.previewId ??= item.id;
      board.width = Math.max(board.width, item.boardWidth || item.x + item.width);
      board.height = Math.max(board.height, item.boardHeight || item.y + item.height);
    }
  }
  return [...boards.values()];
}
export function standaloneImage(row) {
  if (row.items.some((item) => item.kind === 'slice')) return;
  return row.items.find(
    (item) =>
      item.kind === 'board' &&
      item.key === 'image' &&
      !item.layers?.length &&
      /\.(png|jpe?g|webp)$/i.test(item.name)
  );
}
export const assetUrl = (rid, aid, action = 'preview') =>
  apiUrl(`/releases/${rid}/assets/${aid}/${action}`);

export function archivePreview(frame, releaseId, board) {
  function showZip() {
    frame.classList.add('zip-placeholder');
    frame.replaceChildren(el('strong', 'ZIP'));
  }
  if (!board) return showZip();
  const img = image(assetUrl(releaseId, board.id), board.name);
  img.loading = 'lazy';
  img.onerror = showZip;
  frame.append(img);
}

export function archiveBoard(row, item) {
  return row.items.find(
    (board) =>
      board.kind === 'board' &&
      (item.coverBoard === undefined ? !item.documentId : board.key === item.coverBoard)
  );
}
