import { el } from '../shared/ui.js';

// The sidebar is sized from the right edge; the layer pane from the top edge.
export function paneDivider(container, axis, { target, storagePrefix = 'gameui.inspector' } = {}) {
  const vertical = axis === 'width';
  const key = `${storagePrefix}.${axis}`;
  const variable = vertical ? '--inspector-width' : '--tree-height';
  const divider = el('div', null, `pane-divider ${vertical ? 'col-divider' : 'row-divider'}`);
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
  divider.setAttribute('aria-label', vertical ? '调整检查栏宽度' : '调整图层树高度');
  divider.title = divider.getAttribute('aria-label');
  const saved = Number(localStorage.getItem(key));
  if (saved > 0) container.style.setProperty(variable, saved + 'px');
  function resize(value) {
    const max = vertical ? container.clientWidth * 0.62 : container.clientHeight - 105;
    const min = vertical ? 210 : 64;
    const size = Math.max(min, Math.min(Math.round(value), Math.floor(max)));
    container.style.setProperty(variable, size + 'px');
    divider.setAttribute('aria-valuenow', size);
    return size;
  }
  const pane = () => target ?? container.querySelector(vertical ? '.inspector' : '.layer-list');
  const current = () => pane().getBoundingClientRect()[axis];
  let start, initial;
  const point = (e) => (vertical ? -e.clientX : e.clientY);
  divider.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    divider.focus();
    start = point(e);
    initial = current();
    divider.setPointerCapture(e.pointerId);
  };
  divider.onpointermove = (e) => {
    if (divider.hasPointerCapture(e.pointerId)) resize(initial + point(e) - start);
  };
  divider.onlostpointercapture = () => localStorage.setItem(key, Math.round(current()));
  divider.onkeydown = (e) => {
    const delta = (vertical ? { ArrowLeft: 16, ArrowRight: -16 } : { ArrowUp: -16, ArrowDown: 16 })[
      e.key
    ];
    if (!delta) return;
    e.preventDefault();
    localStorage.setItem(key, resize(current() + delta));
  };
  return divider;
}
