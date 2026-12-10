import { signature } from '../identity/signature.js';
import { api, el, button, notice, select } from '../shared/ui.js';
import { actionMenu } from '../shared/action-menu.js';

export function commentAuthorColor(userId) {
  // A golden-angle step spreads consecutive account IDs around the colour wheel.
  return `oklch(48% 0.13 ${(300 + (userId - 1) * 137.508) % 360})`;
}

export function boardComments({
  release,
  board,
  canComment,
  emptyHint = '选择「标注」后，点击或拖框写下评论。',
  list,
  pins,
  selectComment,
  updateCount
}) {
  const endpoint = `/releases/${release}/comments`;
  const pending = new Set();
  const failures = new Map();
  const deleted = new Set();
  const author = select([['', '全部成员']]);
  author.setAttribute('aria-label', '按用户筛选');
  const heading = el('div', null, 'comments-heading');
  heading.append(el('h3', '标注评论'), author);
  list.before(heading);
  let comments = [],
    generation = 0,
    highlight;

  function setCurrent(id, current) {
    const selector = `[data-comment-id="${id}"]`;
    list.querySelector(`${selector} .comment-preview`)?.setAttribute('aria-current', current);
    pins.querySelector(selector)?.setAttribute('aria-current', current);
  }

  function clearSelection() {
    if (!highlight) return;
    setCurrent(highlight.id, 'false');
    highlight.box.remove();
    highlight = null;
  }

  function activate(c, preview, color, fromPin) {
    clearSelection();
    highlight = { id: c.id, box: selectComment(c) };
    highlight.box.style.setProperty('--comment-color', color);
    setCurrent(c.id, 'true');
    if (fromPin) {
      preview.focus({ preventScroll: true });
      preview.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
  }

  async function remove(c, number, trigger) {
    if (
      pending.has(c.id) ||
      !window.confirm(
        `删除第 ${number} 条标注评论？\n${signature(c.author, c.authorRemoved)} · ${c.body}`
      )
    )
      return;
    pending.add(c.id);
    failures.delete(c.id);
    trigger.closest('.comment-row').querySelector('.error')?.remove();
    trigger.disabled = true;
    trigger.textContent = '删除中…';
    trigger.setAttribute('aria-label', `正在删除第 ${number} 条评论`);
    try {
      await api(`${endpoint}/${c.id}`, null, 'DELETE');
      notice(`已删除第 ${number} 条标注评论`);
      deleted.add(c.id);
      if (!list.isConnected) return;
      const index = [...list.children].findIndex((row) => row.dataset.commentId === String(c.id));
      comments = comments.filter((item) => item.id !== c.id);
      const restoreFocus =
        document.activeElement === document.body || document.activeElement === trigger;
      render();
      if (restoreFocus) {
        const targets = list.querySelectorAll('.comment-preview');
        (targets[index] || targets[index - 1] || author).focus();
      }
    } catch (error) {
      if (list.isConnected) {
        failures.set(c.id, `删除失败。${error.message}`);
        pending.delete(c.id);
        render();
        list.querySelector(`[data-comment-id="${c.id}"] .comment-more`)?.focus();
      }
    } finally {
      pending.delete(c.id);
    }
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
    const visible = (c) => !author.value || String(c.uid) === author.value;
    if (highlight && !comments.some((c) => c.id === highlight.id && visible(c))) clearSelection();
    list.replaceChildren();
    pins.replaceChildren();
    if (!comments.length)
      list.append(el('p', canComment ? emptyHint : '此画板暂无标注。', 'muted'));
    comments.forEach((c, index) => {
      if (!visible(c)) return;
      const number = index + 1;
      const color = commentAuthorColor(c.uid);
      const preview = button('', () => activate(c, preview, color, false), 'comment-preview');
      preview.style.setProperty('--comment-color', color);
      const name = signature(c.author, c.authorRemoved);
      preview.setAttribute('aria-label', `${number} ${name} · ${c.body}`);
      preview.append(
        el('span', number, 'comment-number'),
        el('strong', name),
        el('span', c.body, 'comment-body')
      );
      const pin = button(
        number,
        (e) => {
          e.stopPropagation();
          activate(c, preview, color, true);
        },
        'pin'
      );
      pin.dataset.commentId = c.id;
      pin.style.setProperty('--comment-color', color);
      pin.setAttribute(
        'aria-label',
        `定位第 ${number} 条评论，${signature(c.author, c.authorRemoved)}`
      );
      pin.onpointerdown = (e) => e.stopPropagation();
      pin.style.left = (c.x / board.width) * 100 + '%';
      pin.style.top = (c.y / board.height) * 100 + '%';
      pins.append(pin);
      const row = el('div', null, 'comment-row');
      row.dataset.commentId = c.id;
      row.append(preview);
      if (c.canDelete === true) {
        const trigger = button(
          pending.has(c.id) ? '删除中…' : failures.has(c.id) ? '重试删除' : '删除',
          () => remove(c, number, trigger),
          'danger-action'
        );
        trigger.disabled = pending.has(c.id);
        const action = pending.has(c.id) ? '正在删除' : trigger.textContent;
        trigger.setAttribute('aria-label', `${action}第 ${number} 条评论`);
        const more = el('button', '···', 'comment-more');
        more.type = 'button';
        more.setAttribute('aria-label', `第 ${number} 条评论的更多操作`);
        const menu = actionMenu(more, `comment-actions-${c.id}`);
        trigger.addEventListener('click', () => menu.hidePopover(), { capture: true });
        menu.append(trigger);
        row.append(more, menu);
        if (failures.has(c.id)) {
          const message = el('p', failures.get(c.id), 'error');
          message.setAttribute('role', 'alert');
          row.append(message);
        }
      }
      list.append(row);
    });
    if (highlight) setCurrent(highlight.id, 'true');
  }

  author.onchange = render;
  async function refresh() {
    const current = ++generation;
    const all = await api(endpoint);
    if (!list.isConnected || current !== generation) return;
    const next = all.filter(
      (c) => (board.partial ? c.boardKey === board.key : c.board === board.id) && !deleted.has(c.id)
    );
    if (list.childElementCount && JSON.stringify(next) === JSON.stringify(comments)) return;
    comments = next;
    render();
  }
  return { refresh, clearSelection };
}
