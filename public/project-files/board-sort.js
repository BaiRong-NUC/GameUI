import { notice } from '../shared/ui.js';

export function boardSorting(list, save) {
  let drag,
    frame,
    suppressClick = false,
    saving = false;

  async function move(source, target, after) {
    if (saving || !target || source.parentElement !== target.parentElement) return;
    if ((after ? target.nextElementSibling : target.previousElementSibling) === source) return;
    const entry = source.querySelector('.canvas-board-link');
    saving = true;
    try {
      await save({
        id: Number(entry.dataset.boardId),
        groupId: Number(source.dataset.actionGroup) || null,
        targetId: Number(target.querySelector('.canvas-board-link').dataset.boardId),
        after
      });
      document.getElementById(entry.id)?.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      notice(error.message);
    } finally {
      saving = false;
    }
  }

  function markTarget() {
    const { source, x, y } = drag;
    const row = document.elementFromPoint(x, y)?.closest('.canvas-board-row');
    drag.target?.classList.remove('insert-before', 'insert-after');
    drag.target = null;
    if (!row || row === source || row.parentElement !== source.parentElement) return;
    const rect = row.getBoundingClientRect();
    const offset = y - rect.top - rect.height / 2;
    // At the row center, move past the target in the direction of the drag.
    drag.after = Math.abs(offset) < 3 ? rect.top > source.getBoundingClientRect().top : offset > 0;
    drag.target = row;
    row.classList.add(drag.after ? 'insert-after' : 'insert-before');
  }

  function scroll() {
    const { top, bottom, left, right } = list.getBoundingClientRect();
    if (drag.x < left || drag.x > right) return;
    const step = drag.y < top + 22 ? -6 : drag.y > bottom - 22 ? 6 : 0;
    if (!step) return;
    const previous = list.scrollTop;
    list.scrollTop += step;
    if (previous === list.scrollTop) return;
    markTarget();
    frame = requestAnimationFrame(scroll);
  }

  function cancel() {
    if (!drag) return;
    cancelAnimationFrame(frame);
    drag.source.classList.remove('sorting');
    drag.target?.classList.remove('insert-before', 'insert-after');
    drag = null;
  }

  list.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const entry = event.target.closest('.canvas-board-link.sortable');
    if (!entry || saving || event.shiftKey || event.ctrlKey || event.metaKey) return;
    entry.setPointerCapture(event.pointerId);
    drag = {
      source: entry.parentElement,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY
    };
  };
  list.onpointermove = (event) => {
    if (drag?.pointer !== event.pointerId) return;
    if (!suppressClick && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    suppressClick = true;
    drag.source.classList.add('sorting');
    drag.x = event.clientX;
    drag.y = event.clientY;
    markTarget();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(scroll);
  };
  list.onpointerup = (event) => {
    if (drag?.pointer !== event.pointerId) return;
    const { source, target, after } = drag;
    cancel();
    if (target) void move(source, target, after);
  };
  for (const type of ['lostpointercapture', 'pointercancel'])
    list.addEventListener(type, (event) => {
      if (drag?.pointer === event.pointerId) cancel();
    });
  for (const type of ['click', 'dblclick'])
    list.addEventListener(
      type,
      (event) => {
        if (suppressClick && event.detail) event.stopPropagation();
      },
      true
    );
  list.onkeydown = (event) => {
    if (event.key === 'Escape') cancel();
    if (!event.altKey || !event.target.matches('.canvas-board-link.sortable')) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const source = event.target.parentElement;
    const down = event.key === 'ArrowDown';
    const target = down ? source.nextElementSibling : source.previousElementSibling;
    if (target?.matches('.canvas-board-row')) void move(source, target, down);
  };
  return { cancel, isSaving: () => saving };
}
