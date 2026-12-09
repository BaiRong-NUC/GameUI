import { retireResources } from '../releases/release-removal.js';
import { reject } from '../infra/storage.js';

export function checkDraftAnnotations(s, release, parsed) {
  const boards = new Map(parsed.artboards.filter((b) => b.preview).map((b) => [b.id, b]));
  const comments = s.all(
    'SELECT a.key,c.x,c.y,c.w,c.h FROM comments c JOIN assets a ON a.id=c.board WHERE c.release=?',
    release
  );
  for (const comment of comments) {
    const board = boards.get(comment.key);
    if (
      board
        ? comment.x + comment.w > board.width || comment.y + comment.h > board.height
        : !['selected', 'layers'].includes(parsed.scope)
    )
      reject(409, '此次修改会使已有标注超出画板，请调整画板或先处理对应标注');
  }
}

export function saveDraft(s, prior, note, items) {
  items.sort((a, b) => a.id - b.id);
  const snapshot = JSON.stringify(items);
  if (prior.note !== note || prior.items !== snapshot)
    s.run(
      'UPDATE releases SET items=?,note=?,revision=revision+1 WHERE id=?',
      snapshot,
      note,
      prior.id
    );
  if (prior.items !== snapshot) {
    s.run('DELETE FROM initial_imports WHERE release=?', prior.id);
    retireResources(s, JSON.parse(prior.items));
  }
  return { id: prior.id, doc: prior.doc, number: prior.number };
}
