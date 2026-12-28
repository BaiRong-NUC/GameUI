import { button, el, image, input, notice } from '../shared/ui.js';
import { actionMenu } from '../shared/action-menu.js';
import { sortBoardRows } from '../shared/board-order.js';
import { assetUrl } from '../assets/asset-info.js';
import { boardComments, commentAuthorColor } from '../comments/board-comments.js';
import { reviewThreads } from '../comments/review-threads.js';
import { floatingCommentEditor } from '../comments/floating-editor.js';
import { createCanvasView } from './canvas-view.js';
import { paneDivider } from './pane-divider.js';
import { reviewProperties } from './review-properties.js';
import { reviewHitTest } from './review-hit.js';
import { canDownloadSlices, deliverySlices } from '../shared/delivery-slices.js';
import { measureRegion } from './review-measure.js';
import { reviewSlices, reviewSliceProperties } from './review-slices.js';
import { paintPartialBoard, sliceInspection } from './slice-inspection.js';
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
    boards: documentBoards,
    row,
    user,
    openDesign,
    closeBoard,
    openVersion,
    mountFileActions,
    tab,
    selectedSlice,
    openSlice,
    setBoardTab,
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
  const back = button('×', () => editor.discard(closeBoard));
  back.title = '返回项目画布';
  back.setAttribute('aria-label', back.title);
  const inspect = button('标注', () => setMode('inspect')),
    code = button('代码', () => setMode('code'));
  const controls = el('div', null, 'review-controls'),
    zoomLabel = el('output');
  const treeToggle = tool(
    '切换画板列表',
    'M4 3.5h16a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 19V5A1.5 1.5 0 0 1 4 3.5ZM9 4v16',
    () => {
      shell.classList.toggle('tree-toggled');
      syncTreeToggle();
    }
  );
  tree.id = 'review-board-list';
  treeToggle.setAttribute('aria-controls', tree.id);
  treeToggle.classList.add('review-tree-toggle');
  const narrow = matchMedia('(max-width: 900px)');
  function syncTreeToggle() {
    const expanded = tree.checkVisibility({ visibilityProperty: true });
    treeToggle.setAttribute('aria-expanded', expanded);
    treeToggle.title = expanded ? '收起画板列表' : '展开画板列表';
  }
  syncTreeToggle();
  narrow.addEventListener('change', syncTreeToggle);
  inspect.className = code.className = 'review-tab';
  const more = el('button', '···', 'review-more');
  more.type = 'button';
  more.title = '更多操作';
  more.setAttribute('aria-label', more.title);
  const fileMenu = actionMenu(more, 'review-file-menu');
  mountFileActions?.(fileMenu, (action) => editor.discard(action));
  top.append(back, el('strong', board.name), treeToggle, inspect, code, controls, more, fileMenu);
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
    const scope = new URLSearchParams(location.search).get('group');
    const liveBoards = new Map(docs.flatMap((file) => file.boards.map((b) => [b.id, b])));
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
      const rows = [];
      for (const file of [...docs].sort((a, b) =>
        a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      )) {
        const historical = file.id === doc.id && row.id !== file.releases[0]?.id;
        const boards = file.id === doc.id && documentBoards ? documentBoards : file.boards || [];
        for (const b of boards) {
          if (!(b.groupIds ?? [file.groupId]).includes(g.id)) continue;
          if (q && !`${file.name} ${b.name}`.toLowerCase().includes(q)) continue;
          const current =
            file.id === doc.id && (b.id === board.id || (b.key != null && b.key === board.key));
          const entry = button(
            '',
            () => {
              if (!current || scope !== String(g.id ?? 'none'))
                editor.discard(() =>
                  openDesign(file.id, b.id, historical ? row.id : undefined, {
                    group: g.id ?? 'none',
                    tab: mode === 'slices' ? sliceTab : null
                  })
                );
            },
            'review-board-entry'
          );
          if (current) entry.setAttribute('aria-current', 'page');
          entry.dataset.boardId = b.id;
          if (b.partial) entry.dataset.partialKey = b.key;
          entry.dataset.releaseId = historical ? row.id : file.releases[0].id;
          entry.classList.toggle(
            'has-comments',
            Number(entry.dataset.releaseId) === row.id && commentedBoards
              ? commentedBoards.has(b.partial ? b.key : b.id)
              : Boolean(b.hasComments)
          );
          const thumb = b.partial ? b.previewId : b.id;
          const img = image(
            thumb ? assetUrl(historical ? row.id : file.releases[0].id, thumb) + '?thumb=1' : null,
            ''
          );
          img.loading = 'lazy';
          entry.onpointerenter = (event) => {
            if (!thumb || event.pointerType === 'touch' || window.innerWidth <= 600) return;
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
          rows.push({ board: liveBoards.get(b.id), entry });
        }
      }
      for (const { entry } of sortBoardRows(rows, g.id)) folder.append(entry);
      if (rows.length) folderList.append(folder);
    }
  }
  drawTree();
  search.oninput = drawTree;
  const surface = el('div', null, 'surface review-surface'),
    img = board.partial ? null : image(assetUrl(row.id, board.id), board.name),
    previews = el('div', null, 'layer-previews'),
    partialArt = el('div', null, 'layer-previews partial-art'),
    overlay = el('div', null, 'overlay'),
    sliceBoxes = el('div', null, 'overlay review-slice-bounds'),
    pins = el('div', null, 'pins');
  shell.style.setProperty('--comment-color', commentAuthorColor(user.id));
  const caption = el('div', null, 'review-board-name');
  caption.textContent = `${board.name} · ${releaseName(row)}`;
  if (img) surface.append(img);
  else {
    shell.classList.add('partial-board');
    surface.append(partialArt);
  }
  surface.append(previews, caption, sliceBoxes, overlay, pins);
  viewport.append(surface);
  const lens = img && pixelLoupe(img, viewport);
  let mode = 'inspect',
    drawing = false,
    layer,
    candidates = [],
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
    reservePointer: (event) => !!event.target.closest('.floating-comment-editor, .comment-bubble'),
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
  const archive = row.items.find((i) => i.kind === 'archive');
  const nativePsd = board.reviewMarkedOnly;
  const canDownload = canDownloadSlices(project.permissions, row);
  const boardSlices = row.items.filter((i) => i.kind === 'slice' && i.board === board.key);
  const properties = reviewProperties(board, measure, {
    sliceProperties: (layer) =>
      reviewSliceProperties(
        row,
        boardSlices.find((s) => s.id === layer.id),
        project.permissions,
        () => {
          sliceTab = 'slices';
          setMode('slices');
        }
      ),
    selectLayer(next) {
      layer = next;
      hovered = null;
      properties.show(layer, mode === 'code', candidates);
      measure();
    },
    photoshop: !!(nativePsd || board.inspectMarkedOnly || archive?.documentId),
    preference: `gameui.review.platform.${user.id}.${project.id}`
  });
  if (board.partial) paintPartialBoard(row, boardSlices, partialArt, position);
  const slices = deliverySlices(row.items).filter((i) => i.board === board.key && !i.hidden);
  const hitsAt = reviewHitTest(board, slices, nativePsd, boardSlices);
  const downloads = reviewSlices(
    row,
    slices,
    project.permissions,
    sliceBoxes,
    position,
    board.layers?.filter((item) => item.missingMarkedSlice && !item.hidden)
  );
  const slicePanel = el('section', null, 'slice-workspace');
  const switcher = el('div', null, 'slice-tabs');
  const downloadsTab = button(canDownload ? '下载切图' : '查看切图', () =>
    selectSliceTab('slices')
  );
  const inspectorTab = button(openSlice ? '检查与编辑' : '图层检查', () =>
    selectSliceTab('layers')
  );
  switcher.append(downloadsTab, inspectorTab);
  slicePanel.append(switcher, downloads);
  let inspection,
    sliceTab = tab === 'layers' ? 'layers' : 'slices';
  function selectSliceTab(next) {
    sliceTab = next;
    const editing = next === 'layers';
    if (editing && !inspection) {
      inspection = sliceInspection({
        board,
        row,
        permissions: project.permissions,
        boardSlices,
        markedOnly: board.inspectMarkedOnly || archive?.documentId,
        openSlice,
        overlay,
        previews,
        position,
        locate: (bounds) => view.centerOn(bounds)
      });
      slicePanel.append(inspection.panel, inspection.footer);
    }
    overlay.replaceChildren();
    if (inspection) {
      inspection.panel.hidden = !editing;
      inspection.footer.hidden = !editing || !inspection.footer.childElementCount;
      if (editing) inspection.restore();
    }
    previews.hidden = !editing;
    sliceBoxes.hidden = editing || !slices.length;
    downloadsTab.setAttribute('aria-pressed', !editing);
    inspectorTab.setAttribute('aria-pressed', editing);
    downloads.hidden = editing;
    setBoardTab?.(next);
  }
  const history = el('section', null, 'review-history');
  function selectVersion(id) {
    if (id !== row.id) return editor.discard(() => openVersion(id, 'release'));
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
      row.id === doc.releases.find((r) => !r.confirmed && !r.supersededDraft)?.id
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
  const query = new URLSearchParams(location.search);
  const linkedComment = Number(query.get('comment'));
  const canComment = project.permissions.includes('comment');
  const members = project.members ?? project.people ?? [];
  commentPanel.append(commentList);
  side.append(properties.panel, history, slicePanel, commentPanel);
  const comments = boardComments({
    release: row.id,
    board,
    canComment,
    currentUserId: user.id,
    linkedComment: linkedComment ? { id: linkedComment, reply: Number(query.get('reply')) } : null,
    threads: reviewThreads({
      endpoint,
      projectId: project.id,
      currentUserId: user.id,
      viewport,
      surface,
      canComment,
      members,
      version: row.number,
      storageKey: `${boardPrefs}.filter`
    }),
    list: commentList,
    pins,
    beforeSelect: (action) => editor.discard(action),
    updateCommentedBoards(ids) {
      commentedBoards = ids;
      for (const entry of folderList.querySelectorAll(`[data-release-id="${row.id}"]`))
        entry.classList.toggle(
          'has-comments',
          ids.has(entry.dataset.partialKey ?? Number(entry.dataset.boardId))
        );
    },
    updateCount(n) {
      commentPanel.dataset.count = n;
    },
    selectComment(c) {
      if (drawing) applyMode('comments');
      const box = el('i', null, 'layer-box annotation');
      position(box, { ...c, width: c.w, height: c.h });
      surface.append(box);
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
    position,
    enabled: () => canComment && drawing && !view.isPanning(),
    async done(commentId) {
      setMode(commentId ? 'comments' : mode);
      buttons.get('mark')?.focus({ preventScroll: true });
      if (commentId) {
        pins.hidden = false;
        localStorage.setItem(`${commentPrefs}.hidden`, false);
        updateVisibility(buttons.get('visibility'));
        comments.showNew(commentId);
        await comments.refresh();
      }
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
    ['slices', canDownload ? '切图下载' : '切图预览'],
    ['loupe', '吸管']
  ]) {
    if ((key === 'mark' && !canComment) || (key === 'loupe' && !lens)) continue;
    const control = tool(title, paths[key], () => {
      if (key === 'visibility') {
        comments.clearSelection();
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
    if (!keepDrawing) return editor.discard(() => applyMode(next));
    return applyMode(next, true);
  }
  function applyMode(next, keepDrawing = false) {
    drawing = next === 'mark' || keepDrawing;
    if (next !== 'mark') mode = next;
    else if (mode === 'loupe') mode = 'comments';
    if (mode !== 'slices') setBoardTab?.(mode === 'history' ? 'release' : 'board');
    hovered = null;
    lens?.hide();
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
    previews.hidden = true;
    if (mode === 'slices') selectSliceTab(sliceTab);
    commentPanel.hidden = mode !== 'comments';
    comments.showPanel(!commentPanel.hidden);
    sessionStorage.setItem(`${boardPrefs}.open`, !commentPanel.hidden);
    shell.classList.toggle('sampling', mode === 'loupe');
    surface.style.cursor = drawing || mode === 'loupe' ? 'crosshair' : '';
    if (styles) {
      properties.show(layer, mode === 'code', candidates);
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
      hover(e.target.closest('.pin') ? null : hitsAt(point(e))[0]);
  };
  surface.onpointerleave = () => {
    if (hovered) hover(null);
  };
  viewport.onclick = (e) => {
    if (
      e.target.closest('.pin, .review-board-name, .comment-bubble, .floating-comment-editor') ||
      view.isPanning() ||
      view.suppressContextMenu()
    )
      return;
    const location = point(e);
    comments.clearSelection();
    if (drawing) return;
    if (mode === 'slices' && sliceTab === 'layers') {
      inspection.inspect(location ? inspection.hit(location) : undefined);
      return;
    }
    if (!['inspect', 'code', 'comments'].includes(mode)) return;
    candidates = hitsAt(location);
    layer = candidates[0];
    if (mode === 'comments' && (!layer || !setMode('inspect'))) return;
    hovered = null;
    showSide(!!layer);
    if (layer) properties.show(layer, mode === 'code', candidates);
    else properties.close?.();
    measure();
  };
  viewport.onpointermove = (e) => {
    if (mode === 'loupe') lens.sample(e);
  };
  viewport.onpointerleave = lens?.hide;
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
  setMode(
    tab === 'release'
      ? 'history'
      : ['slices', 'layers'].includes(tab)
        ? 'slices'
        : linkedComment || commentsOpen
          ? 'comments'
          : 'inspect'
  );
  view.setDocument(board);
  if (selectedSlice) inspection?.selectAsset(selectedSlice);
  comments.refresh().catch((e) => notice(e.message));
  const destroy = () => {
    narrow.removeEventListener('change', syncTreeToggle);
    comments.destroy();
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
