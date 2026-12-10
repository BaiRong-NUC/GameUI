// Source pixels per design unit. Android factors follow the standard density buckets.
const factors = new Map([
  ['web', [1, 2]],
  ['ios', [1, 2, 3]],
  ['android', [1, 1.5, 2, 3, 4]]
]);

export function readDesignScale(value) {
  if (value === undefined) return;
  if (!factors.get(value?.platform)?.includes(value.factor)) throw Error('交付清单的设计倍率无效');
  return { platform: value.platform, factor: value.factor };
}

// An older exporter can update a board without knowing its design units. A board
// assembled entirely from slices carries its frame metadata on those slices.
export function applyBoardScales(items, previous, parsed) {
  const scales = new Map();
  for (const item of previous) {
    if (item.designScale)
      scales.set(item.kind === 'board' ? item.key : item.board, item.designScale);
  }
  if (parsed.designScale) {
    for (const board of parsed.artboards) scales.set(board.id, parsed.designScale);
  }
  if (!scales.size) return;
  const boards = new Set(items.filter((item) => item.kind === 'board').map((item) => item.key));
  for (const item of items) {
    if (item.kind !== 'board' && item.kind !== 'slice') continue;
    const key = item.kind === 'board' ? item.key : item.board;
    const scale = scales.get(key);
    if (!scale) continue;
    if (item.kind === 'board' || !boards.has(key)) item.designScale = scale;
    else delete item.designScale;
  }
}
