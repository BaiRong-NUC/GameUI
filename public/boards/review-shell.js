import { api, button, el, handle, image, input, notice } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';
import { boardComments, commentAuthorColor } from '../comments/board-comments.js';
import { createCanvasView } from './canvas-view.js';
import { measureRegion, reviewProperties } from './review-properties.js';
import { reviewSlices } from './review-slices.js';
import { pixelLoupe } from './review-loupe.js';

const paths = {
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5 M12 7v5l3 2',
  comments: 'M4 4h16v14H9l-5 3z M8 9h8m-8 4h5',
  mark: 'M4 4h16v14H9l-5 3z M12 7v7m-3.5-3.5h7',
  visibility: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  slices: 'm4 17 11-11 4 4L8 21H4z M13 8l4 4m-1-7 2-2 4 4-2 2',
  loupe: 'm3 21 2-6 10-10 4 4L9 19z M12 5l7 7m-4-9 2-2 6 6-2 2'
};
function tool(label, path, action) {
  const b = button('', action, 'review-tool');
  b.title = label;
  b.setAttribute('aria-label', label);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
    p = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', path);
  svg.append(p);
  b.append(svg);
  return b;
}

export function reviewShell(root, { project, docs, groups, doc, board, row, user, openDesign }) {
  const shell = el('main', null, 'review-shell'),
    top = el('header', null, 'review-top'),
    tree = el('nav', null, 'review-tree'),
    viewport = el('div', null, 'viewport review-viewport'),
    side = el('aside', null, 'review-side');
  root.replaceChildren(shell);
  shell.append(top, tree, viewport, side);
  const back = button('×', () => openDesign(null));
  back.title = '返回项目画布';
  back.setAttribute('aria-label', back.title);
  const inspect = button('标注', () => setMode('inspect')),
    code = button('代码', () => setMode('code'));
  const controls = el('div', null, 'review-controls'),
    zoomLabel = el('output');
  const treeToggle = button(
    '画板',
    () => shell.classList.toggle('tree-toggled'),
    'review-tree-toggle'
  );
  top.append(
    back,
    el('strong', board.name),
    treeToggle,
    inspect,
    code,
    controls,
    button('文件管理', () => openDesign(doc.id))
  );
  const search = input('boards', 'search');
  search.placeholder = '搜索画板';
  search.setAttribute('aria-label', '搜索画板');
  tree.append(search);
  const folderList = el('div');
  tree.append(folderList);
  function drawTree() {
    folderList.replaceChildren();
    const q = search.value.trim().toLowerCase();
    for (const g of [...groups, { id: null, name: '未分组' }]) {
      const folder = el('details');
      folder.open = true;
      folder.append(el('summary', g.path || g.name));
      for (const file of docs.filter((d) => d.groupId === g.id))
        for (const b of file.boards || []) {
          if (q && !`${file.name} ${b.name}`.toLowerCase().includes(q)) continue;
          const entry = button('', () => openDesign(file.id, b.id));
          entry.title = `${file.name} / ${b.name}`;
          if (b.id === board.id) entry.setAttribute('aria-current', 'page');
          const img = image(assetUrl(file.releases[0].id, b.id) + '?thumb=1', '');
          img.loading = 'lazy';
          entry.append(img, el('span', b.name));
          folder.append(entry);
        }
      if (folder.childElementCount > 1) folderList.append(folder);
    }
  }
  drawTree();
  search.oninput = drawTree;
  const surface = el('div', null, 'surface review-surface'),
    img = image(assetUrl(row.id, board.id), board.name),
    overlay = el('div', null, 'overlay'),
    sliceBoxes = el('div', null, 'overlay'),
    pins = el('div', null, 'pins');
  shell.style.setProperty('--comment-color', commentAuthorColor(user.id));
  surface.append(
    img,
    el('span', `${board.name} · 版本 ${row.number}`, 'review-board-name'),
    overlay,
    sliceBoxes,
    pins
  );
  viewport.append(surface);
  const lens = pixelLoupe(img, viewport);
  let mode = 'inspect',
    layer,
    pendingPoint,
    showPins = true;
  const view = createCanvasView({
    viewport,
    board: surface,
    label: zoomLabel,
    getVersion: () => board,
    isDrawing: () => mode === 'mark',
    isOverview: () => true
  });
  function position(node, r) {
    for (const [key, v] of Object.entries({
      left: r.x / board.width,
      top: r.y / board.height,
      width: r.width / board.width,
      height: r.height / board.height
    }))
      node.style[key] = `${100 * v}%`;
  }
  function measure() {
    measureRegion(overlay, board, layer, properties.length, position);
  }
  const properties = reviewProperties(board, measure);
  const archive = row.items.find((i) => i.kind === 'archive');
  const nativePsd =
    !archive && row.items.some((i) => i.kind === 'source' && /\.ps[db]$/i.test(i.name));
  const markedOnly =
    board.reviewMarkedOnly || board.inspectMarkedOnly || archive?.documentId || nativePsd;
  const slices = row.items.filter(
    (i) =>
      i.kind === 'slice' && i.board === board.key && !i.hidden && (!markedOnly || i.marked === true)
  );
  const layers = (board.layers || []).filter(
    (l) => !l.hidden && !l.helper && l.width > 0 && l.height > 0
  );
  const represented = new Set(layers.map((l) => String(l.sliceKey ?? l.layerId)));
  const inspectable = [...layers, ...slices.filter((s) => !represented.has(String(s.key)))].sort(
    (a, b) =>
      a.width * a.height - b.width * b.height ||
      Number(a.type === 'group') - Number(b.type === 'group') ||
      (a.zOrder ?? 0) - (b.zOrder ?? 0)
  );
  const slicePanel = reviewSlices(
    row,
    board,
    slices,
    project.permissions.includes('slice'),
    sliceBoxes,
    position
  );
  const history = el('section');
  history.append(el('h3', '历史版本'));
  for (const version of doc.releases) {
    const item = button(
      `V${version.number}　${version.confirmed ? '已确认' : '草稿'}`,
      async () => {
        const other = await api(`/releases/${version.id}`);
        const target = other.items.find((i) => i.kind === 'board' && i.key === board.key);
        if (!target) throw Error('此版本没有该画板');
        return openDesign(doc.id, target.id, other.id);
      }
    );
    item.setAttribute('aria-pressed', version.id === row.id);
    history.append(item);
  }
  const commentPanel = el('section'),
    composer = el('form', null, 'review-composer'),
    commentList = el('div', null, 'comments');
  const text = el('textarea');
  text.placeholder = '写下评论';
  text.required = true;
  text.maxLength = 1500;
  text.setAttribute('aria-label', '评论内容');
  const save = el('button', '发送评论', 'review-primary');
  save.type = 'submit';
  composer.append(
    text,
    save,
    button('取消', () => setMode('comments'))
  );
  commentPanel.append(composer, commentList);
  side.append(properties.panel, history, slicePanel, commentPanel);
  const comments = boardComments({
    release: row.id,
    board,
    canComment: project.permissions.includes('comment'),
    emptyHint: '点击「添加评论」或按 N，再选择画板上的位置。',
    list: commentList,
    pins,
    updateCount(n) {
      commentPanel.dataset.count = n;
    },
    selectComment(c) {
      setMode('comments');
      const box = el('i', null, 'layer-box annotation');
      position(box, { ...c, width: c.w, height: c.h });
      overlay.append(box);
      return box;
    }
  });
  composer.onsubmit = handle(async (e) => {
    e.preventDefault();
    if (!pendingPoint || save.disabled) return;
    save.disabled = true;
    try {
      await api(`/releases/${row.id}/comments`, {
        board: board.id,
        ...pendingPoint,
        w: 0,
        h: 0,
        body: text.value.trim()
      });
      text.value = '';
      setMode('comments');
      await comments.refresh();
    } finally {
      save.disabled = false;
    }
  });
  const buttons = new Map();
  for (const [key, title] of [
    ['history', '历史版本'],
    ['comments', '评论列表'],
    ['mark', '添加评论 (N)'],
    ['visibility', '隐藏评论'],
    ['slices', '切图下载'],
    ['loupe', '吸管']
  ]) {
    if (key === 'mark' && !project.permissions.includes('comment')) continue;
    const control = tool(title, paths[key], () => {
      if (key === 'visibility') {
        showPins = !showPins;
        pins.hidden = !showPins;
        control.setAttribute('aria-pressed', !showPins);
        control.title = showPins ? '隐藏评论' : '显示评论';
        control.setAttribute('aria-label', control.title);
        if (!showPins) comments.clearSelection();
        return;
      }
      setMode(mode === key ? 'inspect' : key);
    });
    controls.append(control);
    buttons.set(key, control);
  }
  const fit = button('适配', view.fit);
  controls.append(
    button('−', () => view.zoom(view.getScale() / 1.2)),
    zoomLabel,
    button('+', () => view.zoom(view.getScale() * 1.2)),
    fit
  );
  function setMode(next) {
    mode = next;
    pendingPoint = null;
    lens.hide();
    comments.clearSelection();
    overlay.replaceChildren();
    for (const [key, b] of buttons)
      if (key !== 'visibility') b.setAttribute('aria-pressed', key === mode);
    code.setAttribute('aria-pressed', mode === 'code');
    inspect.setAttribute('aria-pressed', mode !== 'code');
    const styles = mode === 'inspect' || mode === 'code';
    properties.panel.hidden = !styles;
    history.hidden = mode !== 'history';
    sliceBoxes.hidden = slicePanel.hidden = mode !== 'slices';
    commentPanel.hidden = !['comments', 'mark'].includes(mode);
    composer.hidden = true;
    shell.classList.toggle('sampling', mode === 'loupe');
    surface.style.cursor = ['mark', 'loupe'].includes(mode) ? 'crosshair' : '';
    if (styles) {
      properties.show(layer, mode === 'code');
      measure();
    }
    if (mode === 'mark') notice('点击画板选择评论位置');
  }
  surface.onclick = (e) => {
    if (e.target.closest('.pin') || view.suppressContextMenu()) return;
    const r = surface.getBoundingClientRect(),
      x = Math.min(
        board.width - 1,
        Math.max(0, Math.floor(((e.clientX - r.left) * board.width) / r.width))
      ),
      y = Math.min(
        board.height - 1,
        Math.max(0, Math.floor(((e.clientY - r.top) * board.height) / r.height))
      );
    if (mode === 'mark') {
      pendingPoint = { x, y };
      composer.hidden = false;
      text.focus();
      const point = el('i', null, 'review-comment-point');
      position(point, { x, y, width: 0, height: 0 });
      overlay.replaceChildren(point);
      return;
    }
    if (!['inspect', 'code'].includes(mode)) return;
    layer = inspectable.find(
      (l) => x >= l.x && y >= l.y && x < l.x + l.width && y < l.y + l.height
    );
    properties.show(layer, mode === 'code');
    measure();
  };
  viewport.onpointermove = (e) => {
    if (mode === 'loupe') lens.sample(e);
  };
  viewport.onpointerleave = lens.hide;
  function key(e) {
    if (
      e.target.closest('textarea,input,select,[contenteditable=true]') ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    )
      return;
    if (e.key.toLowerCase() === 'n' && buttons.has('mark')) setMode('mark');
    else if (e.key === 'Escape') setMode('inspect');
  }
  window.addEventListener('keydown', key);
  setMode('inspect');
  view.setDocument(board);
  comments.refresh().catch((e) => notice(e.message));
  const destroy = () => {
    window.removeEventListener('keydown', key);
    view.destroy();
  };
  return Object.assign(destroy, {
    comments: comments.refresh,
    snapshot: view.manualPosition,
    restore: view.restore,
    updateTree(nextDocs, nextGroups) {
      docs = nextDocs;
      groups = nextGroups;
      drawTree();
    }
  });
}
