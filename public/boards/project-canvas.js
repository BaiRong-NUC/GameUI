import { button, el, image } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';
import { canvasArrangement } from './canvas-arrangement.js';
import { createCanvasView } from './canvas-view.js';

function boardBounds(boards) {
  const x = Math.min(...boards.map((b) => b.x));
  const y = Math.min(...boards.map((b) => b.y));
  const width = Math.max(...boards.map((b) => b.x + b.width)) - x;
  const height = Math.max(...boards.map((b) => b.y + b.height)) - y;
  return { x, y, width, height };
}

export function projectCanvas(
  parent,
  docs,
  groups,
  openDesign,
  onSelection,
  history,
  projectId,
  reload,
  changeFolders
) {
  const byId = new Map(groups.map((g) => [g.id, g]));
  function inGroup(groupId, key) {
    if (groupId == null) return key === 'none';
    for (let node = byId.get(groupId); node; node = byId.get(node.parentId)) {
      if (String(node.id) === key) return true;
    }
    return false;
  }
  const viewport = el('section', null, 'project-viewport');
  viewport.setAttribute('aria-label', '项目画布');
  const plane = el('div', null, 'project-plane');
  const controls = el('div', null, 'canvas-dock');
  const label = el('output');
  const boards = docs.flatMap((doc) => doc.boards.map((b) => ({ ...b, source: b, doc })));
  // Every member uses the same project coordinates, including boards not yet moved.
  const maxWidth = Math.max(
    1,
    Math.sqrt(boards.reduce((sum, b) => sum + b.width * b.height, 0)) * 1.8
  );
  let x = 0,
    y = 0,
    rowHeight = 0;
  const gap = Math.max(32, Math.round(maxWidth / 55));
  // Boards exported from the same Photoshop document share its coordinate system.
  const blocks = new Map();
  for (const b of boards) {
    const key = JSON.stringify([b.doc.groupId, b.sourceDocument || b.doc.id]);
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push(b);
  }
  function placeBlock(boards) {
    const minX = Math.min(...boards.map((b) => b.originX ?? 0));
    const minY = Math.min(...boards.map((b) => b.originY ?? 0));
    const width = Math.max(...boards.map((b) => (b.originX ?? 0) + b.width)) - minX;
    const height = Math.max(...boards.map((b) => (b.originY ?? 0) + b.height)) - minY;
    if (x && x + width > maxWidth) {
      x = 0;
      y += rowHeight + gap;
      rowHeight = 0;
    }
    for (const b of boards) {
      b.x ??= x + (b.originX ?? 0) - minX;
      b.y ??= y + (b.originY ?? 0) - minY;
    }
    x += width + gap;
    rowHeight = Math.max(rowHeight, height);
  }
  for (const block of blocks.values()) {
    const located = block.every((b) => Number.isFinite(b.originX) && Number.isFinite(b.originY));
    const distinct = new Set(block.map((b) => `${b.originX},${b.originY}`)).size === block.length;
    if (located && distinct) placeBlock(block);
    else for (const board of block) placeBlock([board]);
  }
  const heading = el('header', null, 'canvas-heading');
  parent.append(viewport);
  parent.parentElement.querySelector('.canvas-context').replaceChildren(heading);
  viewport.append(plane);
  if (!boards.length) viewport.append(el('p', '此项目还没有画板预览', 'canvas-empty'));
  const cards = new Map();
  const frames = new Map();
  let bounds, target, folderBoards;
  function updateFrames() {
    if (!frames.size) return;
    for (const [frame, items] of frames) position(frame, boardBounds(items));
    const rect = boardBounds(folderBoards);
    target = { ...rect, x: rect.x - bounds.x, y: rect.y - bounds.y };
  }
  const view = createCanvasView({
    viewport,
    board: plane,
    label,
    getVersion: () => bounds,
    getFitBounds: () => target,
    fitMargins: () => {
      const panel = parent.closest('.canvas-shell').querySelector('.sidebar');
      const inset = panel.offsetWidth
        ? panel.getBoundingClientRect().right - viewport.getBoundingClientRect().left + 16
        : 0;
      const tools = viewport.querySelector('.board-align-tools');
      const padding = Math.max(
        controls.offsetHeight + 32,
        tools.offsetTop + tools.offsetHeight + 32
      );
      const height = Math.max(0.3, Math.min(0.86, 1 - (2 * padding) / viewport.clientHeight));
      return { left: inset, width: 0.9, height };
    },
    reservePointer: (event) =>
      event.target.closest('.board-align-tools') || (event.shiftKey && event.button === 0),
    isDrawing: () => false
  });
  function position(card, b) {
    card.dataset.x = b.x;
    card.dataset.y = b.y;
    card.style.width = `${(100 * b.width) / bounds.width}%`;
    card.style.height = `${(100 * b.height) / bounds.height}%`;
    card.style.left = `${(100 * (b.x - bounds.x)) / bounds.width}%`;
    card.style.top = `${(100 * (b.y - bounds.y)) / bounds.height}%`;
  }
  // Match the bitmap to the displayed size, including zoom and high-density screens.
  const previews = new ResizeObserver((entries) => {
    for (const { target: img, contentRect } of entries) {
      const pixels = Math.max(contentRect.width, contentRect.height) * window.devicePixelRatio;
      if (pixels > 480 && Number(img.dataset.longEdge) > 480) {
        img.src = img.dataset.preview;
        previews.unobserve(img);
      } else if (!img.hasAttribute('src')) img.src = img.dataset.preview + '?thumb=1';
    }
  });
  for (const b of boards) {
    const release = b.doc.releases[0].id;
    const card = el('button', null, 'doc-artboard');
    card.type = 'button';
    card.setAttribute('aria-label', b.name);
    card.setAttribute('aria-pressed', 'false');
    card.title = `${b.doc.name} · ${b.name}（双击查看详情）`;
    if (b.sourceArchive)
      card.title += ` · ${b.sourceArchive.replace(/\.zip$/i, '')} · PS 图层 #${b.sourceLayer ?? b.key}`;
    const thumb = image(null, '');
    thumb.dataset.preview = assetUrl(release, b.id);
    thumb.dataset.longEdge = Math.max(b.width, b.height);
    thumb.loading = 'lazy';
    card.append(el('span', b.name), thumb);
    cards.set(b, card);
    card.dataset.boardId = b.id;
    const open = () => openDesign(b.doc.id, b.id);
    card.ondblclick = open;
    card.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        open();
      }
    };
    plane.append(card);
    previews.observe(thumb);
  }
  function fitLayout() {
    if (!boards.length) return;
    bounds = boardBounds(boards);
    for (const [b, card] of cards) position(card, b);
    updateFrames();
    view.fit();
  }
  function setFolders(keys) {
    for (const frame of frames.keys()) frame.remove();
    frames.clear();
    target = null;
    // A board can belong to several folders. Frame each folder, but count and move it once.
    const members = new Set();
    for (const key of keys) {
      const items = boards.filter((board) =>
        (board.groupIds ?? [board.doc.groupId]).some((id) => inGroup(id, key))
      );
      if (!items.length) continue;
      const frame = el('div', null, 'canvas-folder-frame');
      frame.dataset.folder = key;
      frame.setAttribute('aria-hidden', 'true');
      plane.append(frame);
      frames.set(frame, items);
      for (const board of items) members.add(board);
    }
    folderBoards = keys.length ? [...members] : null;
    for (const [board, card] of cards) card.classList.toggle('in-folder', members.has(board));
    let title = '全部画板';
    if (keys.length === 1) title = byId.get(Number(keys[0]))?.name ?? '未分组';
    if (keys.length > 1) title = `已选 ${keys.length} 个文件夹`;
    const count = folderBoards?.length ?? boards.length;
    heading.replaceChildren(el('h1', title), el('span', `${count} 个画板`));
  }
  function focusFolders(keys) {
    setFolders(keys);
    arrangement.selectGroup(folderBoards);
    fitLayout();
  }
  const controller = new AbortController();
  const arrangement = canvasArrangement({
    viewport,
    plane,
    boards,
    cards,
    view,
    position,
    updateFrames,
    history,
    projectId,
    reload,
    controls,
    signal: controller.signal,
    fit: fitLayout,
    origin: () => bounds,
    onSelection(ids, folder) {
      if (!folder && folderBoards) {
        setFolders([]);
        changeFolders([], false);
        // Deselect in place, including when the press starts a drag or a double-click.
        if (bounds) view.restore(view.snapshot());
      }
      onSelection(ids, folder);
    }
  });
  document.addEventListener(
    'click',
    (event) => {
      if (
        !folderBoards ||
        event.target.closest(
          '.project-viewport, .canvas-dock, .group-canvas-choice, .file-group-toggle'
        )
      )
        return;
      arrangement.restoreSelection([]);
    },
    { signal: controller.signal }
  );
  if (boards.length)
    controls.append(
      button('−', () => view.zoom(view.getScale() / 1.25)),
      label,
      button('+', () => view.zoom(view.getScale() * 1.25)),
      button('适配画布', () => (folderBoards ? changeFolders([]) : fitLayout()))
    );
  // Keep controls outside the draggable viewport.
  if (boards.length || history.length) parent.append(controls);
  focusFolders([...new Set(new URLSearchParams(location.search).getAll('group'))]);
  return Object.assign(
    () => {
      controller.abort();
      previews.disconnect();
      view.destroy();
    },
    {
      ...arrangement,
      focusFolders,
      // Keep the same point in project space when a remote move changes the plane's origin.
      snapshot() {
        const state = view.manualPosition();
        if (!state) return;
        return {
          ...state,
          x: state.x - bounds.x * state.scale,
          y: state.y - bounds.y * state.scale
        };
      },
      restore(state) {
        if (!bounds) return;
        view.restore({
          ...state,
          x: state.x + bounds.x * state.scale,
          y: state.y + bounds.y * state.scale
        });
      }
    }
  );
}
