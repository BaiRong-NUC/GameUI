import { signature } from '../identity/signature.js';
import { api, el, button, select } from '../shared/ui.js';
import { commentActions } from './comment-actions.js';

export function commentAuthorColor(userId) {
  if (userId === 1) return '#2878ff';
  return `oklch(54% 0.16 ${(260 + (userId - 1) * 137.508) % 360})`;
}

export function boardComments({
  release,
  board,
  canComment,
  currentUserId,
  emptyHint = '选择「标注」后，点击或拖框写下评论。',
  list,
  pins,
  threads,
  linkedComment,
  updateCommentedBoards,
  beforeSelect = (action) => action(),
  selectComment,
  updateCount
}) {
  const endpoint = `/releases/${release}/comments`;
  const author = select([['', '全部成员']]);
  author.setAttribute('aria-label', '按用户筛选');
  const heading = el('div', null, 'comments-heading');
  heading.append(el('h3', threads ? '评论列表' : '标注评论'), author);
  list.before(heading);
  let comments = [],
    generation = 0,
    highlight,
    panelOpen = false;
  const deleted = new Set();
  function setCurrent(id, current) {
    list
      .querySelector(`[data-comment-id="${id}"] .comment-preview`)
      ?.setAttribute('aria-current', current);
    pins.querySelector(`[data-comment-id="${id}"]`)?.setAttribute('aria-current', current);
  }
  function clearSelection() {
    if (!highlight) return;
    setCurrent(highlight.id, 'false');
    highlight.box.remove();
    highlight = null;
    threads?.close();
  }
  function actions(container, c, number, location) {
    commentActions(container, {
      comment: c,
      number,
      endpoint,
      location,
      canEdit: canComment && c.uid === currentUserId,
      refresh,
      removed() {
        deleted.add(c.id);
        const index = Array.from(list.querySelectorAll('.comment-row')).findIndex(
          (row) => Number(row.dataset.commentId) === c.id
        );
        comments = comments.filter((item) => item.id !== c.id);
        render();
        const previews = list.querySelectorAll('.comment-preview');
        (previews[index] || previews[index - 1] || author).focus({ preventScroll: true });
        return refresh();
      }
    });
  }
  function render() {
    updateCount(comments.length);
    const uid = author.value;
    const authors = new Map(
      comments.map((c) => [String(c.uid), signature(c.author, c.authorRemoved)])
    );
    author.replaceChildren(new Option('全部成员', ''));
    for (const [id, name] of authors) author.add(new Option(name, id));
    author.value = authors.has(uid) ? uid : '';
    const matchesAuthor = (c) => !author.value || String(c.uid) === author.value;
    const visible = (c) => matchesAuthor(c) && (!threads || threads.matches(c));
    const showPin = (c) =>
      threads && !panelOpen ? !c.isRead : visible(c) && (!threads || threads.showPin(c));
    if (
      highlight &&
      !comments.some((c) => c.id === highlight.id && (panelOpen ? visible(c) : showPin(c)))
    )
      clearSelection();
    list.replaceChildren();
    pins.replaceChildren();
    if (threads && !comments.some(visible)) list.append(threads.empty(comments.length));
    else if (!comments.length)
      list.append(el('p', canComment ? emptyHint : '此画板暂无标注。', 'muted'));
    comments.forEach((c, index) => {
      if (!visible(c) && !showPin(c)) return;
      const number = index + 1,
        name = signature(c.author, c.authorRemoved);
      const color = threads && c.isRead ? '#aab2c0' : commentAuthorColor(c.uid);
      function activate(fromPin) {
        if (threads && highlight?.id === c.id) {
          clearSelection();
          return;
        }
        const box = selectComment(c, fromPin);
        if (!box) return;
        clearSelection();
        highlight = { id: c.id, box };
        box.style.setProperty('--comment-color', color);
        setCurrent(c.id, 'true');
        if (fromPin && (!threads || (panelOpen && visible(c)))) {
          preview.focus({ preventScroll: true });
          preview.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        openCard();
      }
      function openCard() {
        threads?.show(c, pin.isConnected && !pins.hidden ? pin : highlight.box, (node) =>
          actions(node, c, number, 'bubble')
        );
      }
      const row = el('div', null, 'comment-row');
      row.dataset.commentId = c.id;
      row.style.setProperty('--comment-color', color);
      const preview = button('', () => beforeSelect(() => activate(false)), 'comment-preview');
      preview.setAttribute('aria-label', `${number} ${name} · ${c.body}`);
      preview.append(
        el('span', number, 'comment-number'),
        el('strong', name),
        el('span', c.body, 'comment-body')
      );
      row.append(preview);
      threads?.decorate(row, preview, c);
      actions(row, c, number, 'list');
      if (visible(c)) list.append(row);
      const pin = button(
        number,
        (e) => {
          e.stopPropagation();
          if (e.detail && !pin.contains(document.elementFromPoint(e.clientX, e.clientY))) return;
          beforeSelect(() => activate(true));
        },
        'pin'
      );
      pin.dataset.commentId = c.id;
      pin.style.setProperty('--comment-color', color);
      pin.setAttribute('aria-label', `定位第 ${number} 条评论，${name}`);
      pin.onpointerdown = (e) => {
        e.stopPropagation();
        if (e.isPrimary && e.button === 0) pin.setPointerCapture(e.pointerId);
      };
      if (showPin(c)) {
        const x = c.x + (threads ? c.w : 0),
          y = c.y + (threads ? c.h : 0);
        pin.style.left = `${(100 * x) / board.width}%`;
        pin.style.top = `${(100 * y) / board.height}%`;
        if (threads && c.w && c.h && !c.isRead) {
          const region = el('i', null, 'comment-region');
          Object.assign(region.style, {
            left: `${(100 * c.x) / board.width}%`,
            top: `${(100 * c.y) / board.height}%`,
            width: `${(100 * c.w) / board.width}%`,
            height: `${(100 * c.h) / board.height}%`
          });
          region.style.setProperty('--comment-color', color);
          pins.append(region);
        }
        pins.append(pin);
      }
      if (highlight?.id === c.id) {
        highlight.box.style.setProperty('--comment-color', color);
        setCurrent(c.id, 'true');
        openCard();
      }
    });
  }
  author.onchange = () => {
    clearSelection();
    render();
  };
  threads?.mount(list, render, refresh, clearSelection);
  async function refresh() {
    const current = ++generation;
    const all = await api(threads ? `${endpoint}?threads=1` : endpoint);
    if (!list.isConnected || current !== generation) return;
    updateCommentedBoards?.(
      new Set(all.filter((c) => !deleted.has(c.id)).map((c) => c.board ?? c.boardKey))
    );
    const next = all.filter(
      (c) => (board.partial ? c.boardKey === board.key : c.board === board.id) && !deleted.has(c.id)
    );
    const target = linkedComment;
    linkedComment = null;
    if (!target && list.childElementCount && JSON.stringify(next) === JSON.stringify(comments))
      return;
    comments = next;
    const linked = panelOpen && target && comments.find((c) => c.id === target.id);
    if (linked) threads.revealFilter(linked);
    render();
    if (linked) {
      const preview = list.querySelector(`[data-comment-id="${linked.id}"] .comment-preview`);
      preview?.click();
      preview?.scrollIntoView({ block: 'nearest' });
      if (target.reply) threads.scrollToReply(target.reply);
    }
  }
  return {
    refresh,
    clearSelection,
    showPanel(open) {
      if (panelOpen !== open) {
        panelOpen = open;
        render();
      }
    },
    showNew(id) {
      author.value = '';
      threads?.showNew();
      linkedComment = { id };
      render();
    },
    destroy: () => threads?.destroy()
  };
}
