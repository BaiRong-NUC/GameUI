import { button, el, image } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';
import { canvasArrangement } from './canvas-arrangement.js';
import { createCanvasView } from './canvas-view.js';
import { folderScope } from '../project-files/folder-scope.js';

export function boardHomeGroup(doc, board) {
  const memberships = board?.groupIds ?? [doc.groupId];
  return (memberships.includes(doc.groupId) ? doc.groupId : memberships[0]) ?? 'none';
}

export function projectCanvas(
  parent,
  docs,
  groups,
  openDesign,
  onSelection,
  history,
  projectId,
  reload
) {
  const group = new URLSearchParams(location.search).get('group');
  const selected = new Set(folderScope());
  const comparing = Array.isArray(window.history.state?.compareFolders);
  const byId = new Map(groups.map((g) => [g.id, g]));
  function inGroup(groupId) {
    if (!selected.size && !comparing) return true;
    if (groupId == null) return selected.has('none');
    for (let node = byId.get(groupId); node; node = byId.get(node.parentId)) {
      if (selected.has(String(node.id))) return true;
    }
    return false;
  }
  const title = comparing
    ? `已选 ${selected.size} 个文件夹`
    : group === null
      ? '全部画板'
      : (byId.get(Number(group))?.name ?? '未分组');
  const viewport = el('section', null, 'project-viewport');
  viewport.setAttribute('aria-label', '项目画布');
  const plane = el('div', null, 'project-plane');
  const controls = el('div', null, 'canvas-dock');
  const label = el('output');
  const all = docs.flatMap((doc) => doc.boards.map((b) => ({ ...b, source: b, doc })));
  // Assign the same initial coordinates in every filter, even before the first move.
  const maxWidth = Math.max(
    1,
    Math.sqrt(all.reduce((sum, b) => sum + b.width * b.height, 0)) * 1.8
  );
  let x = 0,
    y = 0,
    rowHeight = 0;
  const gap = Math.max(32, Math.round(maxWidth / 55));
  // Boards exported from the same Photoshop document share its coordinate system.
  const blocks = new Map();
  for (const b of all) {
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
  const boards = all.filter((b) => (b.groupIds ?? [b.doc.groupId]).some(inGroup));
  const heading = el('header', null, 'canvas-heading');
  heading.append(el('h1', title), el('span', `${boards.length} 个画板`));
  parent.append(viewport);
  parent.parentElement.querySelector('.canvas-context').replaceChildren(heading);
  viewport.append(plane);
  if (!boards.length) {
    viewport.append(
      el(
        'p',
        comparing && !selected.size ? '请在左侧勾选文件夹' : '此范围还没有画板预览',
        'canvas-empty'
      )
    );
    if (!history.length) return () => {};
  }
  const bounds = { id: 'layout' },
    cards = new Map();
  let left, top;
  function measureBounds() {
    left = Math.min(...boards.map((b) => b.x));
    top = Math.min(...boards.map((b) => b.y));
    bounds.width = Math.max(...boards.map((b) => b.x + b.width)) - left;
    bounds.height = Math.max(...boards.map((b) => b.y + b.height)) - top;
    for (const [b, card] of cards) position(card, b);
  }
  if (boards.length) measureBounds();
  const view = createCanvasView({
    viewport,
    board: plane,
    label,
    getVersion: () => (boards.length ? bounds : null),
    fitMargins: () => {
      const panel = parent.closest('.canvas-shell').querySelector('.sidebar');
      const inset = panel.offsetWidth
        ? panel.getBoundingClientRect().right - viewport.getBoundingClientRect().left + 16
        : 0;
      return { left: inset, width: 0.9, height: 0.86 };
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
    card.style.left = `${(100 * (b.x - left)) / bounds.width}%`;
    card.style.top = `${(100 * (b.y - top)) / bounds.height}%`;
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
    position(card, b);
    cards.set(b, card);
    card.dataset.boardId = b.id;
    const open = () =>
      openDesign(b.doc.id, b.id, null, { group: group ?? boardHomeGroup(b.doc, b) });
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
    measureBounds();
    view.fit();
  }
  const controller = new AbortController();
  const arrangement = canvasArrangement({
    viewport,
    plane,
    boards,
    cards,
    view,
    position,
    history,
    projectId,
    reload,
    controls,
    signal: controller.signal,
    fit: fitLayout,
    origin: () => ({ x: left, y: top }),
    onSelection
  });
  if (boards.length)
    controls.append(
      button('−', () => view.zoom(view.getScale() / 1.25)),
      label,
      button('+', () => view.zoom(view.getScale() * 1.25)),
      button('适配画布', fitLayout)
    );
  // Keep controls outside the draggable viewport.
  parent.append(controls);
  view.setDocument(bounds);
  return Object.assign(
    () => {
      controller.abort();
      previews.disconnect();
      view.destroy();
    },
    {
      ...arrangement,
      snapshot: view.manualPosition,
      restore: view.restore
    }
  );
}
