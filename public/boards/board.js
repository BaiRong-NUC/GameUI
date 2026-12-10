import { apiUrl, api, el, notice, button, select, image, link } from '../shared/ui.js';
import { assetUrl, standaloneImage } from '../assets/asset-info.js';
import { centerGuides } from '../assets/slice-editor.js';
import { createCanvasView } from './canvas-view.js';
import { boardComments, commentAuthorColor } from '../comments/board-comments.js';
import { boardPacks } from '../releases/packs.js';
import { layerInspector } from './layer-inspector.js';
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
    boardSlices.sort((a, b) => (a.stackOrder ?? a.id) - (b.stackOrder ?? b.id));
    for (const slice of boardSlices) {
      if (slice.hidden) continue;
      const img = image(assetUrl(row.id, slice.id) + `?v=${slice.version}`, slice.name);
      position(img, slice);
      previews.prepend(img);
    }
    boardChoice.after(
      el(
        'small',
        `${boardSlices.length} 张切图 · ${measure.size(board.width, board.height)}`,
        'muted'
      )
    );
  }
  const slices = markedOnly ? boardSlices.filter((s) => s.marked === true) : boardSlices;
  const slicesByKey = new Map(slices.map((slice) => [slice.key, slice]));
  const boardLayers = (board.layers ?? []).filter(
    (layer) => !markedOnly || slicesByKey.has(layer.sliceKey ?? String(layer.layerId))
  );
  const matched = new Set(boardLayers.map((layer) => layer.sliceKey ?? String(layer.layerId)));
  const raster = markedOnly ? undefined : standaloneImage(row);
  const layers = [
    ...(raster?.id === board.id ? [{ ...board, type: 'slice' }] : []),
    ...slices.filter((i) => !matched.has(i.key)).map((i) => ({ ...i, type: 'slice' })),
    ...boardLayers
  ];
  const sliceFor = (layer) =>
    layer.kind === 'board'
      ? raster
      : slicesByKey.get(
          layer.sliceKey ?? (layer.kind === 'slice' ? layer.key : String(layer.layerId))
        );
  const shown = new Map();
  const unityUrl = apiUrl(`/releases/${row.id}/boards/${board.id}/unity.zip`);
  const unityExport = link('导出 Unity 布局', unityUrl, 'button unity-export');
  function updateUnityExport() {
    const ids = [...shown.keys()].map((index) => sliceFor(layers[index]).id);
    unityExport.href = ids.length ? `${unityUrl}?show=${ids.join(',')}` : unityUrl;
  }
  async function togglePreview(index) {
    if (shown.has(index)) {
      shown.get(index).remove();
      shown.delete(index);
      updateUnityExport();
      return false;
    }
    const slice = sliceFor(layers[index]);
    const img = image(assetUrl(row.id, slice.id) + `?v=${slice.version}`, slice.name);
    try {
      await img.decode();
    } catch {
      throw Error('切图预览加载失败，请重试。');
    }
    position(img, slice);
    img.style.zIndex = layers.length - index;
    previews.append(img);
    shown.set(index, img);
    updateUnityExport();
    return true;
  }
  function locateLayer(index) {
    inspect(index);
    const bounds = sliceFor(layers[index]) || layers[index];
    if (bounds.width > 0 && bounds.height > 0) view.centerOn(bounds);
  }
  const inspector = layerInspector(
    board,
    layers,
    locateLayer,
    openSlice,
    sliceFor,
    togglePreview,
    markedOnly
  );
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
  if (!board.partial && permissions.includes('slice')) {
    const footer = el('div', null, 'inspector-footer');
    boardPacks(footer, row, board, permissions);
    footer.append(unityExport);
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
    if (
      index !== undefined &&
      index === inspector.active &&
      overlay.querySelector('.selected-layer')
    )
      return inspector.reveal();
    overlay.replaceChildren();
    const l = layers[index];
    const slice = l && sliceFor(l);
    const bounds = slice || l;
    function draw(rect, center) {
      overlay.replaceChildren();
      const box = el('i', null, 'layer-box selected-layer');
      box.dataset.label = l.name || l.text;
      position(box, rect);
      overlay.append(box);
      centerGuides(overlay, board, rect, center);
    }
    if (bounds?.width > 0 && bounds.height > 0)
      draw(bounds, bounds.center ?? { x: bounds.width / 2, y: bounds.height / 2 });
    inspector.show(index, slice, draw);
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
    const hit = layers
      .map((layer, i) => ({ layer, l: sliceFor(layer) || layer, i }))
      .filter(
        ({ layer, l, i }) =>
          (!layer.hidden || shown.has(inspector.previewOwner(i))) &&
          !layer.helper &&
          p.x >= l.x &&
          p.y >= l.y &&
          p.x < l.x + l.width &&
          p.y < l.y + l.height
      )
      .sort((a, b) => {
        if (shown.has(a.i) && shown.has(b.i)) return a.i - b.i;
        if (board.partial && !shown.has(a.i) && !shown.has(b.i)) return a.i - b.i;
        return (
          Number(shown.has(b.i)) - Number(shown.has(a.i)) ||
          a.l.width * a.l.height - b.l.width * b.l.height ||
          Number(a.layer.type === 'group') - Number(b.layer.type === 'group')
        );
      })[0];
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
      if (mode === 'mark') setMode('inspect');
      showPanel(true);
      inspector.show(undefined);
      const box = el('i', null, 'layer-box annotation');
      position(box, { ...c, width: c.w, height: c.h });
      overlay.replaceChildren(box);
      return box;
    }
  });
  function outsidePress(event) {
    if (event.button !== 0 || editor.contains(event.target)) return;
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
  if (selectedSlice) {
    const index = layers.findIndex((layer) => sliceFor(layer)?.id === selectedSlice);
    if (index >= 0) inspect(index);
  }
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
