import { api, button, el, image, notice } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';
import { createCanvasView } from './canvas-view.js';

export function projectCanvas(parent, docs, groups, openDesign) {
  const group = new URLSearchParams(location.search).get('group');
  const byId = new Map(groups.map((g) => [g.id, g]));
  function inGroup(doc) {
    if (group === null) return true;
    if (group === 'none') return doc.groupId == null;
    for (let node = byId.get(doc.groupId); node; node = byId.get(node.parentId)) {
      if (String(node.id) === group) return true;
    }
    return false;
  }
  const title = group === null ? '全部画板' : (byId.get(Number(group))?.name ?? '未分组');
  const viewport = el('section', null, 'project-viewport');
  viewport.setAttribute('aria-label', '项目画布');
  const plane = el('div', null, 'project-plane');
  plane.classList.toggle('group-selected', group !== null);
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
  const boards = all.filter((b) => inGroup(b.doc));
  const heading = el('header', null, 'canvas-heading');
  heading.append(el('h1', title), el('span', `${boards.length} 个画板`));
  if (group !== null) heading.append(button('查看全部', () => openDesign(null, null, null, true)));
  parent.append(viewport);
  viewport.append(heading, plane);
  if (!boards.length) {
    viewport.append(el('p', '此范围还没有画板预览', 'canvas-empty'));
    return () => {};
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
  measureBounds();
  const view = createCanvasView({
    viewport,
    board: plane,
    label,
    getVersion: () => bounds,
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
  for (const b of boards) {
    const release = b.doc.releases[0].id;
    const card = el('button', null, 'doc-artboard');
    card.type = 'button';
    card.setAttribute('aria-label', b.name);
    card.title = `${b.doc.name} · ${b.name}（双击查看详情）`;
    const thumb = image(`${assetUrl(release, b.id)}?thumb=1`, '');
    thumb.loading = 'lazy';
    card.append(el('span', b.name), thumb);
    position(card, b);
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
    if (!b.doc.canArrange) continue;
    let drag,
      saving = false;
    card.onpointerdown = (e) => {
      if (e.button !== 0 || saving || view.isPanning()) return;
      drag = { x: b.x, y: b.y, cx: e.clientX, cy: e.clientY };
      card.setPointerCapture(e.pointerId);
    };
    card.onpointermove = (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.cx,
        dy = e.clientY - drag.cy;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      b.x = Math.round(drag.x + dx / view.getScale());
      b.y = Math.round(drag.y + dy / view.getScale());
      position(card, b);
    };
    card.onpointercancel = () => {
      if (drag) {
        b.x = drag.x;
        b.y = drag.y;
        position(card, b);
        drag = null;
      }
    };
    card.onpointerup = async () => {
      const previous = drag;
      drag = null;
      if (!previous?.moved) return;
      saving = true;
      try {
        await api(`/releases/${release}/boards/${b.id}/position`, { x: b.x, y: b.y }, 'PUT');
        Object.assign(b.source, { x: b.x, y: b.y });
      } catch (error) {
        b.x = previous.x;
        b.y = previous.y;
        position(card, b);
        notice(error.message);
      } finally {
        saving = false;
      }
    };
  }
  controls.append(
    button('−', () => view.zoom(view.getScale() / 1.25)),
    label,
    button('+', () => view.zoom(view.getScale() * 1.25)),
    button('适配画布', () => {
      measureBounds();
      view.fit();
    })
  );
  // Keep controls outside the draggable viewport.
  parent.append(controls);
  view.setDocument(bounds);
  return Object.assign(view.destroy, { snapshot: view.manualPosition, restore: view.restore });
}
