import { api, el, notice, button, field, select, image, link } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';
import { createCanvasView } from './canvas-view.js';
import { boardComments } from '../comments/board-comments.js';
import { boardPacks } from '../releases/packs.js';
import { layerInspector } from './layer-inspector.js';

export function boardView(parent, row, permissions, board, changeBoard) {
  const boards = row.items.filter((i) => i.kind === 'board');
  if (!board) return () => {};
  const grid = el('div', null, 'board-grid'),
    main = el('section', null, 'canvas-card'),
    side = el('aside', null, 'inspector'),
    bar = el('div', null, 'canvas-bar'),
    viewport = el('div', null, 'viewport'),
    surface = el('div', null, 'surface'),
    scale = el('output'),
    picker = select(
      boards.map((b) => [b.id, b.name]),
      board.id
    );
  picker.setAttribute('aria-label', '画板');
  picker.onchange = () => changeBoard(Number(picker.value));
  const overlay = el('div', null, 'overlay'),
    pins = el('div', null, 'pins');
  surface.append(image(assetUrl(row.id, board.id), board.name), overlay, pins);
  viewport.append(surface);
  main.append(bar, viewport);
  grid.append(main, side);
  parent.append(grid);
  let mode = 'inspect',
    start = null,
    draft = null;
  const view = createCanvasView({
    viewport,
    board: surface,
    label: scale,
    getVersion: () => board,
    isDrawing: () => mode === 'mark',
    isOverview: () => true,
    hasDraft: () => !!start
  });
  const fit = button('适配', () => view.fit()),
    hand = button('平移', () => setMode(mode === 'pan' ? 'inspect' : 'pan'), 'pan-tool'),
    mark = button('标注', () => setMode(mode === 'mark' ? 'inspect' : 'mark'), 'mark-tool');
  function setMode(v) {
    mode = v;
    view.setHand(v === 'pan');
    hand.classList.toggle('active', v === 'pan');
    mark.classList.toggle('active', v === 'mark');
    viewport.classList.toggle('marking', v === 'mark');
    hand.setAttribute('aria-pressed', String(v === 'pan'));
    mark.setAttribute('aria-pressed', String(v === 'mark'));
    if (v === 'mark') showPanel(true);
  }
  const controls = el('div', null, 'controls');
  controls.append(hand);
  if (permissions.includes('comment')) controls.append(mark);
  function zoomButton(label, sign, step) {
    const control = button(sign, () => view.zoom(view.getScale() * step), 'zoom-step');
    control.setAttribute('aria-label', label);
    return control;
  }
  controls.append(fit, zoomButton('缩小', '−', 1 / 1.2), scale, zoomButton('放大', '+', 1.2));
  const boardChoice = el('div', null, 'board-choice');
  boardChoice.append(
    picker,
    el('span', `${boards.indexOf(board) + 1} / ${boards.length}`, 'muted')
  );
  bar.append(boardChoice, controls);
  const slices = row.items.filter((i) => i.kind === 'slice' && i.board === board.key);
  const layers = [...slices.map((i) => ({ ...i, type: 'slice' })), ...board.layers];
  const inspector = layerInspector(board, layers, inspect);
  const layerTab = button('图层检查', () => showPanel(false));
  const commentTab = button('评论', () => showPanel(true));
  const tabs = el('div', null, 'inspector-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '画板侧栏');
  const scroll = el('div', null, 'inspector-scroll');
  const commentsPanel = el('section');
  const commentList = el('div', null, 'comments'),
    editor = el('div');
  commentsPanel.append(editor, commentList);
  for (const [tab, panel, id] of [
    [layerTab, inspector.panel, 'layers'],
    [commentTab, commentsPanel, 'comments']
  ]) {
    tab.id = `board-tab-${id}`;
    panel.id = `board-panel-${id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    tabs.append(tab);
    scroll.append(panel);
  }
  tabs.onkeydown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const comments = event.key === 'End' || (event.key !== 'Home' && event.target === layerTab);
    showPanel(comments);
    (comments ? commentTab : layerTab).focus();
  };
  side.append(tabs, scroll);
  if (permissions.includes('slice')) {
    const footer = el('div', null, 'inspector-footer');
    boardPacks(footer, row, board, permissions);
    footer.append(
      link(
        '导出 Unity 布局',
        `/api/releases/${row.id}/boards/${board.id}/unity.zip`,
        'button unity-export'
      )
    );
    side.append(footer);
  }
  function showPanel(comments) {
    inspector.panel.hidden = comments;
    commentsPanel.hidden = !comments;
    for (const [tab, active] of [
      [layerTab, !comments],
      [commentTab, comments]
    ]) {
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute('aria-selected', String(active));
    }
    if (!comments && mode === 'mark') setMode('inspect');
  }
  function position(node, r) {
    for (const [key, v] of Object.entries({
      left: r.x / board.width,
      top: r.y / board.height,
      width: r.width / board.width,
      height: r.height / board.height
    }))
      node.style[key] = v * 100 + '%';
  }
  function inspect(index) {
    showPanel(false);
    clearSelection();
    inspector.show(index);
    overlay.replaceChildren();
    const l = layers[index];
    if (!l) return;
    const box = el('i', null, 'layer-box selected-layer');
    box.dataset.label = l.name || l.text;
    position(box, l);
    overlay.append(box);
  }
  function point(e) {
    const rect = surface.getBoundingClientRect();
    const clamp = (n, max) => Math.max(0, Math.min(max, Math.round(n)));
    return {
      x: clamp(((e.clientX - rect.left) * board.width) / rect.width, board.width),
      y: clamp(((e.clientY - rect.top) * board.height) / rect.height, board.height)
    };
  }
  function rect(a, b) {
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y)
    };
  }
  surface.onpointerdown = (e) => {
    if (mode !== 'mark' || e.button !== 0 || view.isPanning()) return;
    clearSelection();
    start = point(e);
    draft = el('i', null, 'layer-box annotation');
    overlay.replaceChildren(draft);
    surface.setPointerCapture(e.pointerId);
  };
  surface.onpointermove = (e) => {
    if (start) position(draft, rect(start, point(e)));
  };
  surface.onpointercancel = () => {
    start = null;
    overlay.replaceChildren();
  };
  surface.onpointerup = (e) => {
    if (!start) return;
    const r = rect(start, point(e));
    start = null;
    position(draft, r);
    showPanel(true);
    editor.replaceChildren();
    const form = el('form'),
      body = el('textarea');
    body.required = true;
    body.maxLength = 1500;
    body.placeholder = '写下这处标注的说明';
    const save = el('button', '保存标注', 'primary');
    form.append(field(`标注位置 ${r.x}, ${r.y} · ${r.width} × ${r.height}`, body), save);
    editor.append(form);
    body.focus();
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      save.disabled = true;
      try {
        await api(`/releases/${row.id}/comments`, {
          board: board.id,
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
          body: body.value
        });
        editor.replaceChildren();
        overlay.replaceChildren();
        setMode('inspect');
        await refresh();
      } catch (e) {
        notice(e.message);
      } finally {
        save.disabled = false;
      }
    };
  };
  surface.onclick = (e) => {
    if (mode !== 'inspect' || view.isPanning() || view.suppressContextMenu()) return;
    const p = point(e);
    const hit = layers
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => p.x >= l.x && p.y >= l.y && p.x < l.x + l.width && p.y < l.y + l.height)
      .sort((a, b) => a.l.width * a.l.height - b.l.width * b.l.height)[0];
    inspect(hit?.i);
  };
  const { refresh, clearSelection } = boardComments({
    release: row.id,
    board,
    canComment: permissions.includes('comment'),
    list: commentList,
    pins,
    updateCount(count) {
      commentTab.textContent = `评论 ${count}`;
    },
    selectComment(c) {
      showPanel(true);
      inspector.show(undefined);
      const box = el('i', null, 'layer-box annotation');
      position(box, { ...c, width: c.w, height: c.h });
      overlay.replaceChildren(box);
      return box;
    }
  });
  showPanel(false);
  setMode('inspect');
  view.setDocument(board);
  refresh().catch((e) => notice(e.message));
  return () => {
    view.destroy();
  };
}
