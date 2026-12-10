import { api, button, el, handle, image, input, notice } from '../shared/ui.js';
import { actionMenu } from '../shared/action-menu.js';
import { assetUrl } from '../assets/asset-info.js';
import { boardComments, commentAuthorColor } from '../comments/board-comments.js';
import { createCanvasView } from './canvas-view.js';
import { paneDivider } from './pane-divider.js';
import { reviewProperties } from './review-properties.js';
import { measureRegion } from './review-measure.js';
import { reviewSlices } from './review-slices.js';
import { pixelLoupe } from './review-loupe.js';
import { signature } from '../identity/signature.js';
import { releaseRail } from '../releases/timeline.js';
import { loadStorage } from '../releases/storage-usage.js';
import { confirmDelivery } from '../releases/confirm.js';

const paths = {
  history: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 6v6h5',
  comments:
    'M5 2.5h14a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM7.5 7h9m-9 4h7m-7 4h4',
  mark: 'M3 20.5V12a9 9 0 1 1 9 9H3zM8 10h8m-8 4h5',
  visibility: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  slices: 'm3 16 11-11 5 5L8 21H3zM14 5l2-2a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3l-2 2',
  loupe: 'm3 21 1-4L14 7l3 3L7 20zM12 5l7 7m-5-5 4-4a2.2 2.2 0 0 1 3 3l-4 4'
};
function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
    p = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}
function tool(label, path, action) {
  const b = button('', action, 'review-tool');
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(icon(path));
  return b;
}

export function reviewShell(
  root,
  { project, docs, groups, doc, board, row, user, openDesign, historyOpen, setHistoryOpen, reload }
) {
  const shell = el('main', null, 'review-shell'),
    top = el('header', null, 'review-top'),
    tree = el('nav', null, 'review-tree'),
    viewport = el('div', null, 'viewport review-viewport'),
    side = el('aside', null, 'review-side');
  root.replaceChildren(shell);
  shell.append(top, tree, viewport, side);
  const divider = paneDivider(shell, 'width', { target: side, storagePrefix: 'gameui.review' });
  divider.title = '向左拖宽，向右收窄';
  shell.append(divider);
  const back = button('×', () => openDesign(null));
  back.title = '返回项目画布';
  back.setAttribute('aria-label', back.title);
  const inspect = button('标注', () => setMode('inspect')),
    code = button('代码', () => setMode('code'));
  const controls = el('div', null, 'review-controls'),
    zoomLabel = el('output');
  const treeToggle = tool('切换画板列表', 'm14 5-7 7 7 7', () => {
    shell.classList.toggle('tree-toggled');
    treeToggle.setAttribute('aria-expanded', tree.checkVisibility({ visibilityProperty: true }));
  });
  treeToggle.classList.add('review-tree-toggle');
  shell.append(treeToggle);
  treeToggle.setAttribute('aria-expanded', tree.checkVisibility({ visibilityProperty: true }));
  inspect.className = code.className = 'review-tab';
  const more = el('button', '···', 'review-more');
  more.type = 'button';
  more.title = '更多操作';
  more.setAttribute('aria-label', more.title);
  const fileMenu = actionMenu(more, 'review-file-menu');
  fileMenu.append(
    button('文件管理', () => {
      fileMenu.hidePopover();
      setMode('history');
    })
  );
  top.append(back, el('strong', board.name), inspect, code, controls, more, fileMenu);
  const search = input('boards', 'search');
  search.placeholder = '搜索画板';
  search.setAttribute('aria-label', '搜索画板');
  const treeHeader = el('header');
  const searchTool = tool(
    '搜索画板',
    'M16 16l5 5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0',
    () => {
      search.hidden = !search.hidden;
      if (search.hidden) {
        search.value = '';
        drawTree();
      } else search.focus();
      searchTool.setAttribute('aria-expanded', !search.hidden);
    }
  );
  search.hidden = true;
  searchTool.setAttribute('aria-expanded', 'false');
  treeHeader.append(el('strong', '全部'), searchTool);
  tree.append(treeHeader, search);
  const preview = el('img', null, 'review-tree-preview');
  preview.hidden = true;
  preview.alt = '';
  shell.append(preview);
  const collapsed = new Set();
  const folderList = el('div');
  tree.append(folderList);
  function drawTree() {
    preview.hidden = true;
    folderList.replaceChildren();
    const q = search.value.trim().toLowerCase();
    for (const g of [...groups, { id: null, name: '未分组' }]) {
      const folder = el('details');
      folder.open = !!q || !collapsed.has(g.id);
      const summary = el('summary');
      summary.append(
        icon('m6 9 6 6 6-6'),
        icon(
          'M3 7V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 1h18'
        ),
        el('span', g.path || g.name)
      );
      if (g.id != null) {
        const author = el('small', signature(g.creatorName, g.creatorRemoved) ?? '创建人未知');
        author.title = `创建人 · ${author.textContent}`;
        summary.append(author);
      }
      folder.append(summary);
      folder.ontoggle = () => {
        if (!q && folder.isConnected) {
          if (folder.open) collapsed.delete(g.id);
          else collapsed.add(g.id);
        }
      };
      for (const file of docs
        .filter((d) => d.groupId === g.id)
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))) {
        const historical = file.id === doc.id && row.id !== file.releases[0]?.id;
        const boards = historical
          ? row.items.filter((item) => item.kind === 'board')
          : file.boards || [];
        for (const b of boards) {
          if (q && !`${file.name} ${b.name}`.toLowerCase().includes(q)) continue;
          const current =
            file.id === doc.id && (b.id === board.id || (b.key != null && b.key === board.key));
          const entry = button(
            '',
            () => {
              if (!current) return openDesign(file.id, b.id, historical ? row.id : undefined);
            },
            'review-board-entry'
          );
          if (current) entry.setAttribute('aria-current', 'page');
          const src = assetUrl(historical ? row.id : file.releases[0].id, b.id);
          const img = image(src + '?thumb=1', '');
          img.loading = 'lazy';
          entry.onpointerenter = (event) => {
            if (event.pointerType === 'touch' || window.innerWidth <= 600) return;
            const width = Math.min(200, (330 * b.width) / b.height);
            const height = (width * b.height) / b.width;
            preview.style.width = `${width}px`;
            preview.style.height = `${height}px`;
            preview.style.left = `${tree.getBoundingClientRect().right + 12}px`;
            preview.style.top = `${Math.max(52, Math.min(innerHeight - height - 12, entry.getBoundingClientRect().top))}px`;
            preview.src = img.src;
            preview.hidden = false;
          };
          entry.onpointerleave = () => (preview.hidden = true);
          entry.append(img, el('span', b.name));
          folder.append(entry);
        }
      }
      if (folder.childElementCount > 1) folderList.append(folder);
    }
  }
  drawTree();
  search.oninput = drawTree;
  const surface = el('div', null, 'surface review-surface'),
    img = image(assetUrl(row.id, board.id), board.name),
    overlay = el('div', null, 'overlay'),
    sliceBoxes = el('div', null, 'overlay review-slice-bounds'),
    pins = el('div', null, 'pins');
  shell.style.setProperty('--comment-color', commentAuthorColor(user.id));
  const caption = el('div', null, 'review-board-name');
  const boardMenuButton = el('button', '···');
  boardMenuButton.type = 'button';
  boardMenuButton.setAttribute('aria-label', '画板操作');
  const boardMenu = actionMenu(boardMenuButton, 'review-board-menu');
  boardMenu.append(
    button('历史版本', () => {
      boardMenu.hidePopover();
      setMode('history');
    })
  );
  caption.append(boardMenuButton, el('span', `${board.name} · 版本${row.number}`));
  shell.append(boardMenu);
  surface.append(img, caption, sliceBoxes, overlay, pins);
  viewport.append(surface);
  const lens = pixelLoupe(img, viewport);
  let mode = 'inspect',
    layer,
    hovered,
    pendingPoint,
    showPins = true;
  const view = createCanvasView({
    viewport,
    board: surface,
    label: zoomLabel,
    getVersion: () => board,
    fitMargins: () => (window.innerWidth > 900 ? { width: 0.62, height: 0.78 } : undefined),
    isDrawing: () => mode === 'mark',
    isOverview: () => true,
    onPanStart: () => hover(null)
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
    measureRegion(overlay, board, layer, hovered, properties.length, position);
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
  // Photoshop numbers painted layers front to back. A smaller copy behind a layer
  // can have nearly identical bounds, as with the two car layers on the home board.
  const hasPaintOrder = (item) => item.type !== 'group' && Number.isFinite(item.zOrder);
  const stackedLayers = layers.filter(hasPaintOrder).sort((a, b) => a.zOrder - b.zOrder);
  const area = (item) => item.width * item.height;
  const regions = [
    ...layers.filter((item) => !hasPaintOrder(item)),
    ...slices.filter((s) => !represented.has(String(s.key)))
  ].sort((a, b) => area(a) - area(b) || Number(a.type === 'group') - Number(b.type === 'group'));
  const slicePanel = reviewSlices(
    row,
    slices,
    project.permissions.includes('slice'),
    sliceBoxes,
    position
  );
  const history = el('section', null, 'review-history');
  let selectionRequest = 0;
  async function selectVersion(id) {
    const request = ++selectionRequest;
    if (id === row.id) return;
    const other = await api(`/releases/${id}`);
    if (!history.isConnected || history.hidden || request !== selectionRequest) return;
    const boards = other.items.filter((item) => item.kind === 'board');
    const target = boards.find((item) => item.key === board.key) ?? boards[0];
    if (!target) return notice(`V${other.number} 没有可查看的画板`);
    return openDesign(doc.id, target.id, id, { tab: 'release' });
  }
  function mountHistory() {
    if (history.childElementCount) return;
    const { rail } = releaseRail(doc, row, user, project, selectVersion, reload, () =>
      setMode('inspect')
    );
    history.append(rail);
    if (
      doc.canEdit &&
      project.permissions.includes('confirm') &&
      row.id === doc.releases.find((r) => !r.confirmed)?.id
    ) {
      history.append(
        button(
          `确认交付 V${row.number}`,
          () => confirmDelivery(row, doc.name, reload),
          'review-primary'
        )
      );
    }
    loadStorage(rail, doc.id);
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
    if (key === 'comments') controls.append(el('hr'));
    controls.append(control);
    buttons.set(key, control);
  }
  const zoomButton = el('button', null, 'review-zoom');
  zoomButton.type = 'button';
  zoomButton.title = '缩放比例';
  zoomButton.append(zoomLabel);
  const zoomMenu = actionMenu(zoomButton, 'review-zoom-menu');
  const zoomBy = (factor) => view.zoom(view.getScale() * factor);
  function zoomOption(label, action) {
    const option = button(label, () => {
      zoomMenu.hidePopover();
      action();
    });
    zoomMenu.append(option);
    return option;
  }
  zoomOption('放大', () => zoomBy(1.2)).append(el('kbd', 'Ctrl +'));
  zoomOption('缩小', () => zoomBy(1 / 1.2)).append(el('kbd', 'Ctrl −'));
  zoomMenu.append(el('hr'));
  const presets = [400, 200, 150, 100, 50, 25];
  const presetButtons = presets.map((pct) => zoomOption(`${pct}%`, () => view.zoom(pct / 100)));
  zoomMenu.append(el('hr'));
  zoomOption('适配', view.fit);
  zoomMenu.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'open')
      presetButtons.forEach((b, i) =>
        b.setAttribute('aria-pressed', view.getScale() === presets[i] / 100)
      );
  });
  controls.append(
    el('hr'),
    button('−', () => zoomBy(1 / 1.2)),
    zoomButton,
    zoomMenu,
    button('+', () => zoomBy(1.2))
  );
  function showSide(visible) {
    if (side.hidden === !visible) return;
    // The canvas normally refits on resize. Keep its origin and scale under the pointer.
    view.restore(view.snapshot());
    side.hidden = !visible;
  }
  function setMode(next) {
    mode = next;
    selectionRequest++;
    setHistoryOpen?.(mode === 'history');
    hovered = null;
    pendingPoint = null;
    lens.hide();
    comments.clearSelection();
    overlay.replaceChildren();
    for (const [key, b] of buttons)
      if (key !== 'visibility') b.setAttribute('aria-pressed', key === mode);
    code.setAttribute('aria-pressed', mode === 'code');
    inspect.setAttribute('aria-pressed', mode !== 'code');
    const styles = mode === 'inspect' || mode === 'code';
    showSide(mode !== 'loupe');
    if (!styles) properties.close?.();
    properties.panel.hidden = !styles;
    history.hidden = mode !== 'history';
    if (!history.hidden) mountHistory();
    slicePanel.hidden = mode !== 'slices';
    sliceBoxes.hidden = !slices.length || (!styles && slicePanel.hidden);
    sliceBoxes.classList.toggle('downloading', mode === 'slices');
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
  function point(e) {
    const r = surface.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom)
      return null;
    return {
      x: Math.floor(((e.clientX - r.left) * board.width) / r.width),
      y: Math.floor(((e.clientY - r.top) * board.height) / r.height)
    };
  }
  function hit(point) {
    if (!point) return null;
    const { x, y } = point;
    const contains = (l) => x >= l.x && y >= l.y && x < l.x + l.width && y < l.y + l.height;
    const front = stackedLayers.find(contains);
    const region = regions.find(contains);
    if (front && (!region || area(front) <= area(region))) return front;
    return region ?? null;
  }
  function hover(next) {
    if (next === hovered) return;
    hovered = next;
    measure();
  }
  surface.onpointermove = (e) => {
    if (
      e.pointerType !== 'touch' &&
      !e.buttons &&
      !view.isPanning() &&
      ['inspect', 'code'].includes(mode)
    )
      hover(e.target.closest('.pin') ? null : hit(point(e)));
  };
  surface.onpointerleave = () => {
    if (hovered) hover(null);
  };
  viewport.onclick = (e) => {
    if (
      e.target.closest('.pin, .review-board-name') ||
      view.isPanning() ||
      view.suppressContextMenu()
    )
      return;
    const location = point(e);
    if (mode === 'mark') {
      if (!location) return;
      pendingPoint = location;
      composer.hidden = false;
      text.focus();
      const point = el('i', null, 'review-comment-point');
      position(point, { ...location, width: 0, height: 0 });
      overlay.replaceChildren(point);
      return;
    }
    if (!['inspect', 'code'].includes(mode)) return;
    layer = hit(location);
    hovered = null;
    showSide(!!layer);
    if (layer) properties.show(layer, mode === 'code');
    else properties.close?.();
    measure();
  };
  viewport.onpointermove = (e) => {
    if (mode === 'loupe') lens.sample(e);
  };
  viewport.onpointerleave = lens.hide;
  function key(e) {
    if (
      e.defaultPrevented ||
      e.target.closest('textarea,input,select,[contenteditable=true]') ||
      document.querySelector('dialog[open]') ||
      e.altKey
    )
      return;
    if (e.ctrlKey || e.metaKey) {
      if (['+', '=', '-', 'Add', 'Subtract'].includes(e.key)) {
        e.preventDefault();
        if (zoomMenu.matches(':popover-open')) zoomMenu.hidePopover();
        zoomBy(e.key === '-' || e.key === 'Subtract' ? 1 / 1.2 : 1.2);
      }
      return;
    }
    if (shell.querySelector(':popover-open')) return;
    if (e.key.toLowerCase() === 'n' && buttons.has('mark')) setMode('mark');
    else if (e.key === 'Escape') setMode('inspect');
  }
  window.addEventListener('keydown', key);
  setMode(historyOpen ? 'history' : 'inspect');
  view.setDocument(board);
  comments.refresh().catch((e) => notice(e.message));
  const destroy = () => {
    window.removeEventListener('keydown', key);
    properties.close?.();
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
