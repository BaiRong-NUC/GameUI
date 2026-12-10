import { el } from '../shared/ui.js';
import { createReviewCode } from './review-code.js';
import { createReviewPlatform } from './review-platform.js';
import { renderStyle } from './review-style.js';

export function reviewProperties(board, changed) {
  const panel = el('section', null, 'review-properties');
  const details = el('div', null, 'review-detail-fields');
  const code = createReviewCode();
  const platform = createReviewPlatform(board, () => {
    refresh();
    changed();
  });
  panel.append(platform.element, details);
  const boardFrame = { name: board.name, x: 0, y: 0, width: board.width, height: board.height };
  let layer, codeOnly;
  function refresh() {
    const item = layer || boardFrame;
    details.replaceChildren();
    if (!codeOnly) renderStyle(details, item, Boolean(layer), platform.length, platform.key);
    details.append(code.render(item, platform));
  }
  return {
    panel,
    length: platform.length,
    close: platform.close,
    show(item, onlyCode) {
      platform.close();
      if (layer !== item || codeOnly !== onlyCode) panel.parentElement?.scrollTo(0, 0);
      layer = item;
      codeOnly = onlyCode;
      refresh();
    }
  };
}
