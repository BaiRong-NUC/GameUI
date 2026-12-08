import { apiUrl } from '../shared/ui.js';
export const kindName = { board: '画板', slice: '切图', source: '源稿', archive: '交付包' };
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
