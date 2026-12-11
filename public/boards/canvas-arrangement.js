import { api, button, el, notice } from '../shared/ui.js';
import { alignPositions, snapMovement } from './board-alignment.js';
import { rememberCanvasAction } from './canvas-undo.js';

export function canvasArrangement({
  viewport,
  plane,
  boards,
  cards,
  view,
  position,
  origin,
  fit,
  history,
  projectId,
  reload,
  controls,
  signal,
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
    folderSelected = false,
    gesture,
    pending,
    suppressClick = false;
  const layoutBoards = () => (folderSelected ? boards : [...selected]);
  const canMove = (items) => items.length > 0 && items.every((b) => b.doc.canArrange);
  const undoButton = button('撤回', undo);
  undoButton.setAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
  controls.append(undoButton);
  function updateTools() {
    const deleted = !!history.at(-1)?.undoToken;
    undoButton.textContent = deleted ? '撤销删除' : '撤回';
    undoButton.title = deleted
      ? '恢复上一次删除的画板 (Ctrl+Z)'
      : '撤回上一次画板移动或排列 (Ctrl+Z)';
    const items = layoutBoards();
    toolbar.hidden = items.length < 2 || !canMove(items);
    for (const control of toolbar.children)
      control.disabled =
        !!pending || (control.dataset.alignment === 'distribute' && items.length < 3);
    undoButton.disabled = !!pending || !history.length;
  }
  function select(values, folder = false) {
    folderSelected = folder;
    selected = new Set(values);
    for (const [b, card] of cards) card.setAttribute('aria-pressed', String(selected.has(b)));
    plane.classList.toggle('group-selected', folder);
    updateTools();
    onSelection(
      [...selected].map((b) => b.id),
      folder
    );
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
  const snapshot = (items = [...selected]) =>
    items.map(({ id, x, y, width, height }) => ({ id, x, y, width, height }));
  function apply(positions) {
    for (const { id, x, y } of positions) {
      const b = byId.get(id);
      Object.assign(b, { x, y });
      position(cards.get(b), b);
    }
  }
  const batchUrl = `/projects/${projectId}/board-positions`;
  function persist(action, onFailure) {
    pending = action()
      .then(() => true)
      .catch((error) => {
        onFailure(error);
        notice(error.message);
        return false;
      })
      .finally(() => {
        pending = null;
        if (viewport.isConnected) updateTools();
      });
    updateTools();
    return pending;
  }
  function save(before, fitLayout = false) {
    const undoPositions = [],
      positions = [];
    for (const { id, x, y } of before) {
      const b = byId.get(id);
      if (x === b.x && y === b.y) continue;
      const release = b.doc.releases[0].id;
      positions.push({ id, release, x: b.x, y: b.y });
      undoPositions.push({ id, release, x, y, expected: { x: b.x, y: b.y } });
    }
    if (!positions.length) return;
    return persist(
      async () => {
        const [first] = positions;
        if (positions.length === 1)
          await api(
            `/releases/${first.release}/boards/${first.id}/position`,
            { x: first.x, y: first.y },
            'PUT'
          );
        else await api(batchUrl, { positions }, 'PUT');
        for (const { id, x, y } of positions) Object.assign(byId.get(id).source, { x, y });
        rememberCanvasAction(history, { positions: undoPositions, fitLayout });
        if (fitLayout && viewport.isConnected) fit();
      },
      () => apply(before)
    );
  }
  async function undo() {
    if (gesture) return;
    while (pending) if (!(await pending) || !viewport.isConnected) return;
    const entry = history.at(-1);
    if (!entry) return;
    const forget = () => {
      const index = history.indexOf(entry);
      if (index >= 0) history.splice(index, 1);
    };
    if (entry.undoToken) {
      await persist(
        async () => {
          const { updated } = await api(
            `/projects/${projectId}/canvas-boards`,
            { action: 'restore', undoToken: entry.undoToken },
            'PUT'
          );
          forget();
          if (viewport.isConnected) {
            await reload();
            notice(`已恢复 ${updated} 个画板`);
          }
        },
        (error) => {
          if ([403, 404, 409].includes(error.status)) forget();
        }
      );
      return;
    }
    if (
      !entry.positions.every(({ id, release }) => {
        const b = byId.get(id);
        return b?.doc.canArrange && b.doc.releases[0].id === release;
      })
    ) {
      forget();
      updateTools();
      notice('画板或移动权限已更新，此步撤回已跳过');
      return;
    }
    await persist(
      async () => {
        await api(batchUrl, { positions: entry.positions }, 'PUT');
        forget();
        apply(entry.positions);
        for (const { id, x, y } of entry.positions) Object.assign(byId.get(id).source, { x, y });
        if (entry.fitLayout && viewport.isConnected) fit();
      },
      (error) => {
        if ([403, 404, 409].includes(error.status)) forget();
      }
    );
  }
  window.addEventListener(
    'keydown',
    (e) => {
      if (
        e.key.toLowerCase() !== 'z' ||
        !(e.ctrlKey || e.metaKey) ||
        e.shiftKey ||
        e.altKey ||
        e.defaultPrevented ||
        e.isComposing ||
        e.target.closest?.(
          'input,textarea,select,[contenteditable]:not([contenteditable=false])'
        ) ||
        document.querySelector('dialog[open], :popover-open') ||
        (!history.length && !pending)
      )
        return;
      e.preventDefault();
      if (!e.repeat) void undo();
    },
    { signal }
  );

  for (const [axis, alignment, title, path] of [
    ['x', 'arrange', '横向排列', 'M2 4h6v12H2z M12 4h6v8h-6z'],
    ['y', 'arrange', '纵向排列', 'M2 4h6v12H2z M12 8h6v8h-6z'],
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
      const items = layoutBoards();
      if (pending || !canMove(items)) return;
      const before = snapshot(items);
      apply(alignPositions(before, axis, alignment));
      await save(before, alignment === 'arrange' || alignment === 'distribute');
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
    if (alignment === 'arrange') control.append(el('span', title));
    toolbar.append(control);
  }
  updateTools();
  window.addEventListener('canvas-undo-ended', updateTools, { signal });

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
  // The pan handler captures blank presses before they reach the board drag handler.
  viewport.addEventListener(
    'pointerdown',
    () => {
      suppressClick = false;
    },
    true
  );
  viewport.addEventListener('pointerdown', (e) => {
    if (
      e.button !== 0 ||
      !e.isPrimary ||
      pending ||
      view.isPanning() ||
      e.target.closest('.board-align-tools, .canvas-heading')
    )
      return;
    const board = boardAt(e.target);
    if (!e.shiftKey && !board) return;
    const marquee = e.shiftKey;
    if (!marquee && !selected.has(board)) select([board]);
    if (!marquee && !canMove([...selected])) return;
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
    selectGroup: () => select([], true),
    hasBoard: (id) => byId.has(id),
    restoreSelection: (ids) => select([...ids].map((id) => byId.get(id)).filter(Boolean)),
    isSaving: () => !!pending
  };
}
