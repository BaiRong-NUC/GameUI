import { button, el } from '../shared/ui.js';
import { actionMenu } from '../shared/action-menu.js';
import { createReviewCode } from './review-code.js';
import { createReviewPlatform } from './review-platform.js';
import { renderStyle } from './review-style.js';

export function reviewProperties(board, changed, options) {
  const panel = el('section', null, 'review-properties');
  const details = el('div', null, 'review-detail-fields');
  const code = createReviewCode();
  const platform = createReviewPlatform(
    board,
    () => {
      refresh();
      changed();
    },
    options
  );
  panel.append(platform.element, details);
  const boardFrame = {
    name: board.name,
    x: 0,
    y: 0,
    width: board.width,
    height: board.height,
    cornerRadii: [0, 0, 0, 0]
  };
  let layer,
    codeOnly,
    candidates = [];
  function layerPicker() {
    if (!layer || candidates.length < 2) return;
    const group = el('div', null, 'review-layer-picker');
    const trigger = el('button', layer.name);
    trigger.type = 'button';
    trigger.title = '选择此处的图层';
    trigger.setAttribute('aria-label', `${trigger.title} · ${layer.name}`);
    const menu = actionMenu(trigger, 'review-overlapping-layers');
    for (const item of candidates) {
      const option = button('', () => {
        menu.hidePopover();
        options.selectLayer(item);
        panel.querySelector('.review-layer-picker > button')?.focus({ preventScroll: true });
      });
      const size = `${platform.length(item.width)} × ${platform.length(item.height)}`;
      const position = `${platform.length(item.x)}, ${platform.length(item.y)}`;
      const ambiguous = candidates.some(
        (other) =>
          other !== item &&
          other.name === item.name &&
          other.width === item.width &&
          other.height === item.height
      );
      option.append(el('span', item.name), el('small', ambiguous ? `${position} · ${size}` : size));
      option.title = `${item.name} · ${position} · ${size}`;
      if (item.layerId != null) option.dataset.layerId = item.layerId;
      option.setAttribute('aria-pressed', String(item === layer));
      menu.append(option);
    }
    group.append(trigger, menu);
    return group;
  }
  function refresh() {
    const item = layer || boardFrame;
    details.replaceChildren();
    if (!codeOnly)
      renderStyle(details, item, Boolean(layer), platform.length, platform.key, layerPicker());
    if (!codeOnly && item.kind === 'slice' && item.marked)
      details.append(options.sliceProperties(item));
    else details.append(code.render(item, platform));
  }
  return {
    panel,
    length: platform.length,
    close: platform.close,
    show(item, onlyCode, atPoint = []) {
      platform.close();
      if (layer !== item || codeOnly !== onlyCode) panel.parentElement?.scrollTo(0, 0);
      layer = item;
      candidates = atPoint;
      codeOnly = onlyCode;
      refresh();
    }
  };
}
