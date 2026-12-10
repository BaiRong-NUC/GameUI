import { api, button, el, notice } from '../shared/ui.js';
import { alignPositions, snapMovement } from './board-alignment.js';

export function canvasArrangement({
  viewport,
  plane,
  boards,
  cards,
  view,
  position,
  origin,
  onSelection
}) {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const selectionBox = el('div', null, 'board-marquee');
  const guideLayer = el('div', null, 'board-guides');
  const toolbar = el('div', null, 'board-align-tools');
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '对齐画板');
  selectionBox.hidden = toolbar.hidden = true;
  viewport.append(selectionBox, toolbar);
  plane.append(guideLayer);
  let selected = new Set(),
    gesture,
    saving = false,
    suppressClick = false;
  const canMove = () => selected.size && [...selected].every((b) => b.doc.canArrange);
  function select(values) {
    selected = new Set(values);
    for (const [b, card] of cards) card.setAttribute('aria-pressed', String(selected.has(b)));
    plane.classList.toggle(
      'group-selected',
      !selected.size && new URLSearchParams(location.search).has('group')
    );
    toolbar.hidden = selected.size < 2 || !canMove();
    for (const control of toolbar.children)
      control.disabled =
        saving || (control.dataset.alignment === 'distribute' && selected.size < 3);
    onSelection([...selected].map((b) => b.id));
  }
  function selectBoard(id, locate) {
    const board = byId.get(id);
    if (!board) return false;
    select([board]);
    if (locate) {
      const { x, y } = origin();
      view.centerOn({ x: board.x - x, y: board.y - y, width: board.width, height: board.height });
    }
    return true;
  }
  const snapshot = () =>
    [...selected].map(({ id, x, y, width, height }) => ({ id, x, y, width, height }));
  function apply(positions) {
    for (const { id, x, y } of positions) {
      const b = byId.get(id);
      Object.assign(b, { x, y });
      position(cards.get(b), b);
    }
  }
  async function save(before) {
    const changes = before
      .map((p) => byId.get(p.id))
      .filter((b, i) => b.x !== before[i].x || b.y !== before[i].y);
    if (!changes.length) return;
    saving = true;
    for (const control of toolbar.children) control.disabled = true;
    try {
      const positions = changes.map(({ id, doc, x, y }) => ({
        id,
        release: doc.releases[0].id,
        x,
        y
      }));
      const [first] = positions;
      if (positions.length === 1)
        await api(
          `/releases/${first.release}/boards/${first.id}/position`,
          { x: first.x, y: first.y },
          'PUT'
        );
      else await api(`/projects/${changes[0].doc.pid}/board-positions`, { positions }, 'PUT');
      for (const b of changes) Object.assign(b.source, { x: b.x, y: b.y });
    } catch (error) {
      apply(before);
      notice(error.message);
    } finally {
      saving = false;
      if (viewport.isConnected) select(selected);
    }
  }

  for (const [axis, alignment, title, path] of [
    ['x', 'start', '左对齐', 'M4 2v16M7 6h10M7 13h6'],
    ['x', 'center', '水平居中', 'M10 2v16M3 6h14M6 13h8'],
    ['x', 'end', '右对齐', 'M16 2v16M3 6h10M7 13h6'],
    ['y', 'start', '顶对齐', 'M4 2v16M7 6h10M7 13h6'],
    ['y', 'center', '垂直居中', 'M10 2v16M3 6h14M6 13h8'],
    ['y', 'end', '底对齐', 'M16 2v16M3 6h10M7 13h6'],
    ['x', 'distribute', '水平等距分布', 'M3 3v14M10 6v8M17 3v14'],
    ['y', 'distribute', '垂直等距分布', 'M3 3v14M10 6v8M17 3v14']
  ]) {
    const control = button('', async () => {
      if (saving || !canMove()) return;
      const before = snapshot();
      apply(alignPositions(before, axis, alignment));
      await save(before);
    });
    control.dataset.alignment = alignment;
    control.title = title;
    control.setAttribute('aria-label', title);
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 20 20');
    icon.setAttribute('aria-hidden', 'true');
    const lines = document.createElementNS(icon.namespaceURI, 'path');
    lines.setAttribute('d', path);
    if (axis === 'y') lines.setAttribute('transform', 'rotate(90 10 10)');
    icon.append(lines);
    control.append(icon);
    toolbar.append(control);
  }

  function drawGuides(guides) {
    guideLayer.replaceChildren();
    const scale = view.getScale(),
      base = origin();
    for (const { axis, at, from, to } of guides) {
      const vertical = axis === 'x';
      const line = el('i');
      line.style.left = `${((vertical ? at : from) - base.x) * scale}px`;
      line.style.top = `${((vertical ? from : at) - base.y) * scale}px`;
      line.style[vertical ? 'height' : 'width'] = `${(to - from) * scale}px`;
      guideLayer.append(line);
    }
  }
  function boardAt(target) {
    return byId.get(Number(target.closest('.doc-artboard')?.dataset.boardId));
  }
  viewport.addEventListener('pointerdown', (e) => {
    if (
      e.button !== 0 ||
      !e.isPrimary ||
      saving ||
      view.isPanning() ||
      e.target.closest('.board-align-tools, .canvas-heading')
    )
      return;
    suppressClick = false;
    const board = boardAt(e.target);
    if (!e.shiftKey && !board) return;
    const marquee = e.shiftKey;
    if (!marquee && !selected.has(board)) select([board]);
    if (!marquee && !canMove()) return;
    gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, marquee, before: snapshot(), board };
    // Retain a board as the click target so the native dblclick can open it.
    (board ? cards.get(board) : viewport).setPointerCapture(e.pointerId);
  });
  viewport.addEventListener('pointermove', (e) => {
    if (!gesture || e.pointerId !== gesture.id) return;
    const dx = e.clientX - gesture.x,
      dy = e.clientY - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    if (gesture.marquee) {
      const left = Math.min(gesture.x, e.clientX),
        top = Math.min(gesture.y, e.clientY);
      const frame = viewport.getBoundingClientRect();
      Object.assign(selectionBox.style, {
        left: `${left - frame.left}px`,
        top: `${top - frame.top}px`,
        width: `${Math.abs(dx)}px`,
        height: `${Math.abs(dy)}px`
      });
      selectionBox.hidden = false;
      const hits = boards.filter((b) => {
        const r = cards.get(b).getBoundingClientRect();
        return (
          r.left <= left + Math.abs(dx) &&
          r.right >= left &&
          r.top <= top + Math.abs(dy) &&
          r.bottom >= top
        );
      });
      select([...gesture.before.map((b) => byId.get(b.id)), ...hits]);
    } else {
      const scale = view.getScale();
      const { offset, guides } = snapMovement(
        gesture.before,
        boards.filter((b) => !selected.has(b)),
        { x: dx / scale, y: dy / scale },
        6 / scale
      );
      apply(gesture.before.map((b) => ({ id: b.id, x: b.x + offset.x, y: b.y + offset.y })));
      drawGuides(guides);
    }
  });
  function finish(e) {
    if (!gesture || e.pointerId !== gesture.id) return;
    const { before, marquee, moved, board } = gesture;
    gesture = null;
    guideLayer.replaceChildren();
    selectionBox.hidden = true;
    suppressClick = moved || marquee;
    if (e.type !== 'pointerup') {
      if (marquee) select(before.map((b) => byId.get(b.id)));
      else apply(before);
    } else if (marquee && !moved && board) {
      const next = new Set(selected);
      if (!next.delete(board)) next.add(board);
      select(next);
    } else if (!marquee && moved) void save(before);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    viewport.addEventListener(type, finish);
  viewport.addEventListener('click', (e) => {
    if (suppressClick || e.target.closest('.board-align-tools, .canvas-heading')) return;
    const board = boardAt(e.target);
    select(board ? [board] : []);
  });
  viewport.addEventListener(
    'dblclick',
    (e) => {
      if (suppressClick || e.shiftKey) e.stopPropagation();
    },
    true
  );
  return {
    selectBoard,
    restoreSelection: (ids) => select([...ids].map((id) => byId.get(id)).filter(Boolean)),
    isSaving: () => saving
  };
}
