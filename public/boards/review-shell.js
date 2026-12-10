import { button, el, image, input, notice } from '../shared/ui.js';
import { actionMenu } from '../shared/action-menu.js';
import { assetUrl } from '../assets/asset-info.js';
import { boardComments, commentAuthorColor } from '../comments/board-comments.js';
import { reviewThreads } from '../comments/review-threads.js';
import { floatingCommentEditor } from '../comments/floating-editor.js';
import { createCanvasView } from './canvas-view.js';
import { paneDivider } from './pane-divider.js';
import { reviewProperties } from './review-properties.js';
import { measureRegion } from './review-measure.js';
import { reviewSlices } from './review-slices.js';
import { pixelLoupe } from './review-loupe.js';
import { signature } from '../identity/signature.js';
import { releaseRail } from '../releases/timeline.js';
import { releaseName } from '../releases/release-name.js';
import { loadStorage } from '../releases/storage-usage.js';
import { confirmDelivery } from '../releases/confirm.js';

const paths = {
  history: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 6v6h5',
  comments:
    'M5 2.5h14a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM7.5 7h9m-9 4h7m-7 4h4',
  mark: 'M3 20.5V12a9 9 0 1 1 9 9H3zM8 10h8m-8 4h5',
  visibility:
    'M1.5 12s3.8-8.2 10.5-8.2S22.5 12 22.5 12 18.7 20.2 12 20.2 1.5 12 1.5 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  closedEye:
    'M1.5 7.3c1.8 4.8 5.6 7.6 10.5 7.6s8.7-2.8 10.5-7.6M5.1 12.4l-2 2.6m9-.1v3.4m6.8-5.9 2 2.6',
  slices:
    'm2.2 17.8 11-11 4.7 4.7-7.7 7.7c-2.1 2.1-5.2 2.3-8-1.4ZM13.2 6.8l4.2-4.2a2 2 0 0 1 2.8 0l.8.8a2 2 0 0 1 0 2.8l-3.6 4',
  loupe:
    'm14 6.8 4.5-4.5a2.8 2.8 0 0 1 4 4L18 10.8m-5.7-6 7.2 7.2M13 7.7 3.6 17a3 3 0 0 0-.7 2.8l-.8 2.1 2.2-.7a3 3 0 0 0 2.6-.8l9.6-9.6'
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
  {
    project,
    docs,
    groups,
    doc,
    board,
    row,
    user,
    openDesign,
    openVersion,
    mountFileActions,
    historyOpen,
    setHistoryOpen,
    reload
  }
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
  mountFileActions?.(fileMenu);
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
  let commentedBoards;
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
      for (const file of [...docs].sort((a, b) =>
        a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      )) {
        const historical = file.id === doc.id && row.id !== file.releases[0]?.id;
        const boards = historical
          ? row.items.filter((item) => item.kind === 'board')
          : file.boards || [];
        for (const b of boards) {
          if (!(b.groupIds ?? [file.groupId]).includes(g.id)) continue;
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
          entry.dataset.boardId = b.id;
          entry.dataset.releaseId = historical ? row.id : file.releases[0].id;
          entry.classList.toggle(
            'has-comments',
            Number(entry.dataset.releaseId) === row.id && commentedBoards
              ? commentedBoards.has(b.id)
              : Boolean(b.hasComments)
          );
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
  caption.append(boardMenuButton, el('span', `${board.name} · ${releaseName(row)}`));
  shell.append(boardMenu);
  surface.append(img, caption, sliceBoxes, overlay, pins);
  viewport.append(surface);
  const lens = pixelLoupe(img, viewport);
  let mode = 'inspect',
    drawing = false,
    layer,
    hovered;
  const commentPrefs = `gameui.comments.${user.id}.${project.id}`;
  const boardPrefs = `${commentPrefs}.${row.id}.${board.key}`;
  pins.hidden = localStorage.getItem(`${commentPrefs}.hidden`) === 'true';
  const view = createCanvasView({
    viewport,
    board: surface,
    label: zoomLabel,
    getVersion: () => board,
    fitMargins: () => (window.innerWidth > 900 ? { width: 0.62, height: 0.78 } : undefined),
    isDrawing: () => drawing,
    reservePointer: (event) => !!event.target.closest('.floating-comment-editor'),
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
  const frames = new Map(slices.filter((s) => s.marked).map((s) => [String(s.key), s]));
  const layerById = new Map(layers.map((l) => [String(l.layerId), l]));
  const frameOf = (l) => frames.get(String(l.sliceKey ?? l.layerId));
  function insideExportedGroup(layer) {
    const visited = new Set();
    let parent = layer;
    while (parent.parentId != null && !visited.has(parent.parentId)) {
      visited.add(parent.parentId);
      parent = layerById.get(String(parent.parentId));
      if (!parent) break;
      if (frameOf(parent)) return true;
    }
    return false;
  }
  // A marked group and its painted children share one export frame on the artboard.
  const inspectable = layers
    .filter((l) => frameOf(l) || !insideExportedGroup(l))
    .map((l) => {
      const frame = frameOf(l);
      return frame ? { ...l, ...frame } : l;
    });
  const represented = new Set(layers.map((l) => String(l.sliceKey ?? l.layerId)));
  // Photoshop numbers painted layers front to back. A smaller copy behind a layer
  // can have nearly identical bounds, as with the two car layers on the home board.
  const hasPaintOrder = (item) =>
    (item.type !== 'group' || item.marked) && Number.isFinite(item.zOrder);
  const stackedLayers = inspectable.filter(hasPaintOrder).sort((a, b) => a.zOrder - b.zOrder);
  const area = (item) => item.width * item.height;
  const regions = [
    ...inspectable.filter((item) => !hasPaintOrder(item)),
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
  function selectVersion(id) {
    if (id !== row.id) return openVersion(id, 'release');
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
  const commentPanel = el('section', null, 'review-comments'),
    commentList = el('div', null, 'comments');
  const endpoint = `/releases/${row.id}/comments`;
  const canComment = project.permissions.includes('comment');
  const members = project.members ?? project.people ?? [];
  commentPanel.append(commentList);
  side.append(properties.panel, history, slicePanel, commentPanel);
  const comments = boardComments({
    release: row.id,
    board,
    canComment,
    threads: reviewThreads({
      endpoint,
      canComment,
      members,
      version: row.number,
      storageKey: `${boardPrefs}.filter`
    }),
    list: commentList,
    pins,
    updateCommentedBoards(ids) {
      commentedBoards = ids;
      for (const entry of folderList.querySelectorAll(`[data-release-id="${row.id}"]`))
        entry.classList.toggle('has-comments', ids.has(Number(entry.dataset.boardId)));
    },
    updateCount(n) {
      commentPanel.dataset.count = n;
    },
    selectComment(c) {
      if (!setMode('comments')) return;
      const box = el('i', null, 'layer-box annotation');
      position(box, { ...c, width: c.w, height: c.h });
      overlay.append(box);
      const target = box.getBoundingClientRect(),
        frame = viewport.getBoundingClientRect();
      if (
        target.right <= frame.left ||
        target.left >= frame.right ||
        target.bottom <= frame.top ||
        target.top >= frame.bottom
      )
        view.centerOn({ x: c.x, y: c.y, width: c.w, height: c.h });
      return box;
    }
  });
  const editor = floatingCommentEditor({
    viewport,
    surface,
    board,
    endpoint,
    members,
    position,
    enabled: () => canComment && drawing && !view.isPanning(),
    async done(saved) {
      setMode(saved ? 'comments' : mode);
      buttons.get('mark')?.focus({ preventScroll: true });
      if (saved) await comments.refresh();
    }
  });
  function updateVisibility(control) {
    control.title = pins.hidden ? '显示评论' : '隐藏评论';
    control.setAttribute('aria-label', control.title);
    control.setAttribute('aria-pressed', pins.hidden);
  }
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
        pins.hidden = !pins.hidden;
        localStorage.setItem(`${commentPrefs}.hidden`, pins.hidden);
        updateVisibility(control);
        return;
      }
      if (key === 'mark') return setMode(drawing ? mode : 'mark');
      setMode(mode === key ? 'inspect' : key, key === 'comments' && drawing);
    });
    if (key === 'visibility') {
      control.classList.add('review-visibility');
      control.append(icon(paths.closedEye));
      updateVisibility(control);
    }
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
  function setMode(next, keepDrawing = false) {
    if (next === 'mark' && drawing) return true;
    if (!keepDrawing && !editor.discard()) return false;
    drawing = next === 'mark' || keepDrawing;
    if (next !== 'mark') mode = next;
    else if (mode === 'loupe') mode = 'comments';
    setHistoryOpen?.(mode === 'history');
    hovered = null;
    lens.hide();
    comments.clearSelection();
    overlay.replaceChildren();
    for (const [key, b] of buttons)
      if (key !== 'visibility')
        b.setAttribute('aria-pressed', key === 'mark' ? drawing : key === mode);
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
    commentPanel.hidden = mode !== 'comments';
    sessionStorage.setItem(`${boardPrefs}.open`, !commentPanel.hidden);
    shell.classList.toggle('sampling', mode === 'loupe');
    surface.style.cursor = drawing || mode === 'loupe' ? 'crosshair' : '';
    if (styles) {
      properties.show(layer, mode === 'code');
      measure();
    }
    if (next === 'mark') notice('点击画板或拖框添加评论');
    return true;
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
      !drawing &&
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
    if (drawing || !['inspect', 'code'].includes(mode)) return;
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
  const commentsOpen = sessionStorage.getItem(`${boardPrefs}.open`) === 'true';
  setMode(historyOpen ? 'history' : commentsOpen ? 'comments' : 'inspect');
  view.setDocument(board);
  comments.refresh().catch((e) => notice(e.message));
  const destroy = () => {
    editor.destroy();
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
