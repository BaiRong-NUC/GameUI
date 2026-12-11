import { api, el, notice, button, select, image } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';
import { paintPartialBoard, sliceInspection } from './slice-inspection.js';
import { createCanvasView } from './canvas-view.js';
import { boardComments, commentAuthorColor } from '../comments/board-comments.js';
import { designMeasurements } from './design-measurements.js';

import { paneDivider } from './pane-divider.js';

export function boardView(
  parent,
  row,
  permissions,
  boards,
  board,
  currentUserId,
  changeBoard,
  openSlice,
  selectedSlice
) {
  if (!board) return () => {};
  const measure = designMeasurements(board.designScale);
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
  picker.onchange = () => changeBoard(boards[picker.selectedIndex].id);
  const overlay = el('div', null, 'overlay'),
    pins = el('div', null, 'pins');
  const previews = el('div', null, 'layer-previews');
  if (!board.partial) surface.append(image(assetUrl(row.id, board.id), board.name));
  surface.append(previews, overlay, pins);
  viewport.append(surface);
  main.append(bar, viewport);
  grid.style.setProperty('--comment-color', commentAuthorColor(currentUserId));
  grid.append(main);
  if (board.partial) grid.classList.add('partial-board');
  grid.append(paneDivider(grid, 'width'), side);
  parent.append(grid);
  let mode = 'inspect',
    start = null,
    draft = null,
    activeDraft = null,
    savedDraft = null;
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
    if (v !== 'mark' && activeDraft) dismissEditor(true);
    mode = v;
    view.setHand(v === 'pan');
    hand.classList.toggle('active', v === 'pan');
    mark.classList.toggle('active', v === 'mark');
    viewport.classList.toggle('marking', v === 'mark');
    hand.setAttribute('aria-pressed', String(v === 'pan'));
    mark.setAttribute('aria-pressed', String(v === 'mark'));
    if (v === 'mark') {
      showPanel(true);
      if (savedDraft) openEditor(savedDraft.region, savedDraft.text);
    }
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
  const boardSlices = row.items.filter((i) => i.kind === 'slice' && i.board === board.key);
  const markedOnly =
    board.inspectMarkedOnly || row.items.some((i) => i.kind === 'archive' && i.documentId);
  if (board.partial) {
    paintPartialBoard(row, boardSlices, previews, position);
    boardChoice.after(
      el(
        'small',
        `${boardSlices.length} 张切图 · ${measure.size(board.width, board.height)}`,
        'muted'
      )
    );
  }
  const inspector = sliceInspection({
    board,
    row,
    permissions,
    boardSlices,
    markedOnly,
    openSlice,
    overlay,
    previews,
    position,
    locate: (bounds) => view.centerOn(bounds)
  });
  const layerTab = button(board.partial || markedOnly ? '切图检查' : '图层检查', () =>
    showPanel(false)
  );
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
  side.append(inspector.footer);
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
    if (mode !== 'mark' || editor.firstChild || e.button !== 0 || view.isPanning()) return;
    clearSelection();
    start = point(e);
    draft = el('i', null, 'layer-box annotation draft-mark');
    position(draft, rect(start, start));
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
    openEditor(r);
  };
  function dismissEditor(remember) {
    const { region, body, save } = activeDraft;
    savedDraft =
      remember && !save.disabled && body.value.trim() ? { region, text: body.value } : null;
    activeDraft = null;
    editor.replaceChildren();
    draft.remove();
  }
  function openEditor(r, text = '') {
    savedDraft = null;
    draft = el('i', null, 'layer-box annotation draft-mark');
    overlay.replaceChildren(draft);
    position(draft, r);
    showPanel(true);
    editor.replaceChildren();
    const form = el('form', null, 'annotation-form'),
      body = el('textarea');
    body.required = true;
    body.maxLength = 1500;
    body.placeholder = '写下这处标注的说明';
    body.setAttribute('aria-label', '标注说明');
    body.value = text;
    const header = el('div', null, 'annotation-heading');
    header.append(
      el('strong', '新标注'),
      el(
        'small',
        `X ${measure.value(r.x)}　Y ${measure.value(r.y)} · ${measure.size(r.width, r.height)}`
      )
    );
    const save = el('button', '保存标注', 'primary');
    save.type = 'submit';
    activeDraft = { region: r, body, save };
    const actions = el('div', null, 'annotation-actions');
    actions.append(
      button('取消', () => {
        dismissEditor(false);
        setMode('pan');
        mark.focus();
      }),
      save
    );
    form.append(header, body, actions);
    editor.append(form);
    body.focus();
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      save.disabled = true;
      try {
        await api(`/releases/${row.id}/comments`, {
          ...(board.partial ? { boardKey: board.key } : { board: board.id }),
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
          body: body.value
        });
        if (editor.contains(form)) {
          dismissEditor(false);
          setMode('inspect');
        }
        await refresh();
      } catch (e) {
        notice(e.message);
      } finally {
        save.disabled = false;
      }
    };
  }
  surface.onclick = (e) => {
    if (mode !== 'inspect' || view.isPanning() || view.suppressContextMenu()) return;
    const p = point(e);
    showPanel(false);
    clearSelection();
    inspector.inspect(inspector.hit(p));
  };
  const { refresh, clearSelection } = boardComments({
    release: row.id,
    board,
    currentUserId,
    canComment: permissions.includes('comment'),
    list: commentList,
    pins,
    updateCount(count) {
      commentTab.textContent = `评论 ${count}`;
    },
    selectComment(c) {
      if (mode === 'mark') setMode('inspect');
      showPanel(true);
      inspector.inspect(undefined);
      const box = el('i', null, 'layer-box annotation');
      position(box, { ...c, width: c.w, height: c.h });
      overlay.replaceChildren(box);
      return box;
    }
  });
  function outsidePress(event) {
    if (event.button !== 0 || editor.contains(event.target) || event.target.closest('dialog'))
      return;
    if (
      activeDraft &&
      !activeDraft.save.disabled &&
      !mark.contains(event.target) &&
      !hand.contains(event.target)
    )
      setMode('pan');
    if (!event.target.closest('.comment-row, .pin')) clearSelection();
  }
  document.addEventListener('pointerdown', outsidePress, true);
  showPanel(false);
  setMode('inspect');
  view.setDocument(board);
  if (selectedSlice) inspector.selectAsset(selectedSlice);
  refresh().catch((e) => notice(e.message));
  const destroy = () => {
    document.removeEventListener('pointerdown', outsidePress, true);
    view.destroy();
  };
  return Object.assign(destroy, {
    comments: refresh,
    snapshot: view.manualPosition,
    restore: view.restore
  });
}
