import { avatar } from '../identity/avatars.js';
import { signature } from '../identity/signature.js';
import { api, button, el, handle, time } from '../shared/ui.js';
import { memberMentions } from './member-mentions.js';
import { notifyCommentMembers } from './notify-members.js';

const filters = new Map([
  ['all', '全部'],
  ['unread', '未读'],
  ['read', '已读']
]);
function timestamp(value) {
  const date = new Date(value);
  const stamp = el(
    'time',
    date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
      : time(value)
  );
  stamp.dateTime = value;
  stamp.title = date.toLocaleString('zh-CN');
  return stamp;
}

export function reviewThreads({
  endpoint,
  projectId,
  currentUserId,
  canComment,
  storageKey,
  version,
  members,
  viewport,
  surface
}) {
  const tabs = el('div', null, 'comment-filters');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', '评论阅读状态');
  let filter = localStorage.getItem(storageKey);
  if (!filters.has(filter)) filter = 'unread';
  let refresh,
    clear,
    active,
    anchor,
    parentReply = null,
    submitting = false;
  const drafts = new Map();
  const collapsed = new Set();
  const card = el('section', null, 'comment-bubble');
  card.setAttribute('aria-label', '画板评论');
  card.hidden = true;
  const header = el('header'),
    read = button(
      '✓',
      async () => {
        const c = active;
        read.disabled = true;
        try {
          await api(
            `${endpoint}/${c.id}/read`,
            { read: !c.isRead, lastReply: c.replies.at(-1)?.id ?? 0 },
            'PUT'
          );
          if (active?.id === c.id) clear();
          await refresh();
        } finally {
          read.disabled = false;
        }
      },
      'thread-read'
    );
  header.append(el('strong', '评论'), el('small', `版本${version}`), read);
  const discussion = el('div', null, 'bubble-messages');
  const footer = el('footer');
  const toolbar = el('div', null, 'comment-editor-actions');
  const notify = button(
    '通知成员',
    () => notifyCommentMembers(`${endpoint}/${active.id}/notify`, projectId, currentUserId),
    'reply-toggle'
  );
  const form = el('form', null, 'thread-reply-form');
  const text = el('textarea');
  text.setAttribute('aria-label', '回复内容');
  text.maxLength = 1500;
  text.required = true;
  const send = el('button', '发送回复', 'comment-submit');
  send.type = 'submit';
  function replyTo(target) {
    if (submitting) return;
    parentReply = target === active ? null : target.id;
    text.placeholder = `回复 ${signature(target.author, target.authorRemoved)}…`;
    drafts.set(active.id, { body: text.value, parentReply });
    form.hidden = false;
    toolbar.hidden = true;
    text.focus();
  }
  const reply = button('回复', () => replyTo(active), 'reply-toggle');
  const cancel = button('取消', () => {
    form.hidden = true;
    toolbar.hidden = false;
    reply.focus();
  });
  const actions = el('div', null, 'comment-editor-actions');
  actions.append(cancel, send);
  form.append(text, memberMentions(text, members, 'reply-mention-list'), actions);
  text.oninput = () => {
    drafts.set(active.id, { body: text.value, parentReply });
    send.disabled = !text.value.trim();
  };
  form.onsubmit = handle(async (event) => {
    event.preventDefault();
    if (submitting || !active || !text.value.trim()) return;
    const id = active.id;
    submitting = text.readOnly = send.disabled = true;
    try {
      const posted = await api(`${endpoint}/${id}/replies`, {
        body: text.value.trim(),
        parentReply
      });
      drafts.delete(id);
      if (active?.id === id) {
        text.value = '';
        form.hidden = true;
        toolbar.hidden = false;
      }
      await refresh();
      if (active?.id === id) revealReply(posted.id);
    } finally {
      submitting = text.readOnly = false;
      send.disabled = !text.value.trim();
    }
  });
  toolbar.append(notify, reply);
  if (canComment) footer.append(toolbar, form);
  card.append(header, discussion, footer);
  viewport.append(card);
  card.addEventListener('wheel', (e) => e.stopPropagation());
  function place() {
    if (card.hidden || !anchor) return;
    const a = anchor.getBoundingClientRect(),
      v = viewport.getBoundingClientRect();
    const gap = 8,
      w = card.offsetWidth,
      h = card.offsetHeight;
    const right = a.right - v.left + gap,
      left = a.left - v.left - gap - w;
    const beside = right + w <= v.width - gap ? 'right' : left >= gap ? 'left' : 'below';
    const x = beside === 'left' ? left : beside === 'right' ? right : a.left - v.left - w / 2;
    const center = (a.bottom + a.top) / 2 - v.top;
    const y =
      beside === 'below'
        ? a.bottom - v.top + gap + h <= v.height - gap
          ? a.bottom - v.top + gap
          : a.top - v.top - h - gap
        : center - h * 0.35;
    const top = Math.max(gap, Math.min(y, v.height - h - gap));
    card.style.left = `${Math.max(gap, Math.min(x, v.width - w - gap))}px`;
    card.style.top = `${top}px`;
    card.style.setProperty('--tip', `${Math.max(14, Math.min(center - top, h - 14))}px`);
    card.dataset.placement = beside;
  }
  const resize = new ResizeObserver(place);
  resize.observe(viewport);
  resize.observe(card);
  const pan = new MutationObserver(place);
  pan.observe(surface, { attributes: true, attributeFilter: ['style'] });
  function entry(c, mountActions, parent) {
    const message = el('article', null, 'bubble-message');
    if (parent) message.dataset.replyId = c.id;
    const name = signature(c.author, c.authorRemoved);
    const line = el('div', null, 'bubble-byline');
    line.append(el('strong', name));
    if (parent) {
      const target = signature(parent.author, parent.authorRemoved);
      const to = el('small', `回复 ${target}`, 'reply-to-name');
      to.title = to.textContent;
      line.append(to);
    }
    line.append(timestamp(c.created));
    mountActions?.(line);
    if (parent && canComment) {
      const respond = button('回复', () => replyTo(c), 'reply-to-message');
      respond.setAttribute('aria-label', `回复 ${name}`);
      line.append(respond);
    }
    message.append(avatar({ id: c.uid, name }), line, el('p', c.body));
    return message;
  }
  function renderDiscussion(thread, mountActions) {
    const root = el('div', null, 'bubble-node');
    root.append(entry(thread, mountActions));
    const nodes = new Map([[null, { node: root, message: thread }]]);
    for (const r of thread.replies) {
      const parent = nodes.get(r.parentReply ?? null);
      if (!parent.branch) {
        const key = `${thread.id}/${r.parentReply ?? 'root'}`;
        const branch = el('details', null, 'reply-branch');
        branch.open = !collapsed.has(key);
        branch.ontoggle = () => {
          if (!branch.isConnected) return;
          if (branch.open) collapsed.delete(key);
          else collapsed.add(key);
        };
        branch.append(el('summary'));
        parent.node.append(branch);
        parent.branch = branch;
      }
      const node = el('div', null, 'bubble-node');
      node.append(entry(r, null, parent.message));
      parent.branch.append(node);
      nodes.set(r.id, { node, message: r });
    }
    for (const { branch } of nodes.values())
      if (branch) branch.firstChild.textContent = `${branch.childElementCount - 1} 条回复`;
    discussion.replaceChildren(root);
  }
  function revealReply(id) {
    const message = discussion.querySelector(`[data-reply-id="${id}"]`);
    for (
      let branch = message?.closest('details');
      branch;
      branch = branch.parentNode.closest('details')
    )
      branch.open = true;
    message?.scrollIntoView({ block: 'nearest' });
  }
  return {
    mount(list, render, reload, close) {
      refresh = reload;
      clear = close;
      for (const [value, label] of filters) {
        const tab = button(label, () => {
          clear();
          filter = value;
          localStorage.setItem(storageKey, value);
          for (const b of tabs.children) b.setAttribute('aria-pressed', b === tab);
          render();
        });
        tab.setAttribute('aria-pressed', filter === value);
        tabs.append(tab);
      }
      list.before(tabs);
    },
    matches: (c) => filter === 'all' || (filter === 'read') === c.isRead,
    revealFilter(c) {
      if (this.matches(c)) return;
      filter = 'all';
      for (const tab of tabs.children) tab.setAttribute('aria-pressed', tab === tabs.firstChild);
    },
    scrollToReply: revealReply,
    showNew() {
      if (filter === 'read') tabs.children[1].click();
    },
    showPin: (c) => !c.isRead || filter === 'read',
    empty(count) {
      const empty = el('div', null, 'comment-empty');
      empty.setAttribute('role', 'status');
      empty.append(
        el('i'),
        el('strong', count ? `暂无${filters.get(filter)}评论` : '该设计图无评论')
      );
      if (!count && canComment) {
        const hint = el('p');
        hint.append('按 ', el('kbd', 'N'), ' 快速创建');
        empty.append(hint);
      }
      return empty;
    },
    decorate(row, preview, c) {
      row.dataset.read = c.isRead;
      preview.append(
        timestamp(c.created),
        el('small', `版本${version}`, 'comment-version'),
        el('small', `${c.replies.length} 条回复`, 'comment-reply-count')
      );
    },
    show(c, pin, mountActions) {
      if (active?.id !== c.id) {
        const draft = drafts.get(c.id);
        text.value = draft?.body ?? '';
        parentReply = draft?.parentReply ?? null;
        form.hidden = !text.value;
        toolbar.hidden = !form.hidden;
        send.disabled = submitting || !text.value.trim();
        discussion.scrollTop = 0;
      }
      active = c;
      const target = c.replies.find((r) => r.id === parentReply) ?? c;
      text.placeholder = `回复 ${signature(target.author, target.authorRemoved)}…`;
      anchor = pin;
      card.hidden = false;
      read.setAttribute('aria-label', c.isRead ? '标为未读' : '标为已读');
      read.title = read.getAttribute('aria-label');
      read.setAttribute('aria-pressed', c.isRead);
      renderDiscussion(c, mountActions);
      place();
    },
    close() {
      card.hidden = true;
      active = anchor = null;
    },
    destroy() {
      resize.disconnect();
      pan.disconnect();
      card.remove();
    }
  };
}
