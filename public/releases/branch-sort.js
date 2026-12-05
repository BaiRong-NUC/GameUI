import { el } from '../shared/ui.js';

export function enableBranchSorting(viewport, canvas, count, move) {
  let source, target, ghost;
  const handles = Array.from({ length: count }, (_, index) => {
    const handle = el('button', '⠿', 'lane-grip');
    handle.type = 'button';
    handle.draggable = true;
    handle.dataset.lane = index;
    handle.title = '拖动分支排序，也可使用上下方向键';
    handle.onkeydown = (e) => {
      const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const next = index + step;
      if (next >= 0 && next < count) {
        move(index, next);
        handles[next].focus();
      }
    };
    canvas.append(handle);
    return handle;
  });
  function clear() {
    canvas
      .querySelectorAll('.drag-lane,.drop-before,.drop-after')
      .forEach((n) => n.classList.remove('drag-lane', 'drop-before', 'drop-after'));
    source = target = undefined;
    ghost?.remove();
  }
  viewport.ondragstart = (e) => {
    const item = e.target.closest('[data-lane]');
    if (!item || e.target.closest('.graph-more')) return e.preventDefault();
    source = Number(item.dataset.lane);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', handles[source].getAttribute('aria-label'));
    ghost = el('div', handles[source].getAttribute('aria-label'), 'lane-drag-preview');
    viewport.append(ghost);
    e.dataTransfer.setDragImage(ghost, 12, 12);
    canvas.querySelectorAll(`[data-lane="${source}"]`).forEach((n) => n.classList.add('drag-lane'));
  };
  viewport.ondragover = (e) => {
    if (source === undefined) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    // A root's drop area includes every fork down to the next root divider.
    const separators = canvas.querySelectorAll('.root-divider');
    const next = Array.from(separators).filter(
      (divider) => e.clientY >= divider.getBoundingClientRect().top
    ).length;
    if (target === next) return;
    handles[target]?.classList.remove('drop-before', 'drop-after');
    target = next;
    if (target !== source)
      handles[target].classList.add(target < source ? 'drop-before' : 'drop-after');
  };
  viewport.ondrop = (e) => {
    if (source === undefined) return;
    e.preventDefault();
    const from = source,
      to = target;
    clear();
    if (to !== undefined && to !== from) move(from, to);
  };
  viewport.ondragend = clear;
  return handles;
}
