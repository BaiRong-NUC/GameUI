import { signature } from '../identity/signature.js';
import { api, button, el, handle, notice, time } from '../shared/ui.js';
import { memberMentions } from './member-mentions.js';

const filters = new Map([
  ['all', '全部'],
  ['unread', '未读'],
  ['read', '已读']
]);

export function reviewThreads({ endpoint, canComment, storageKey, version, members }) {
  const tabs = el('div', null, 'comment-filters');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', '评论阅读状态');
  let filter = localStorage.getItem(storageKey) || 'all';
  if (!filters.has(filter)) filter = 'all';
  let render,
    refresh,
    replying,
    submitting = false;
  const drafts = new Map();
  const reading = new Set();
  const form = el('form', null, 'thread-reply-form');
  const text = el('textarea');
  text.placeholder = '写下回复，@ 团队成员';
  text.setAttribute('aria-label', '回复内容');
  text.maxLength = 1500;
  text.required = true;
  const send = el('button', '发送回复', 'comment-submit');
  send.type = 'submit';
  text.oninput = () => {
    drafts.set(replying, text.value);
    send.disabled = !text.value.trim();
  };
  form.onsubmit = handle(async (event) => {
    event.preventDefault();
    if (submitting || !replying || !text.value.trim()) return;
    submitting = text.readOnly = send.disabled = true;
    try {
      await api(`${endpoint}/${replying}/replies`, { body: text.value.trim() });
      drafts.delete(replying);
      replying = null;
      form.remove();
      await refresh();
    } finally {
      submitting = text.readOnly = send.disabled = false;
    }
  });
  form.append(text, memberMentions(text, members, 'reply-mention-list'), send);

  async function mark(c, read) {
    if (reading.has(c.id) || c.isRead === read) return;
    reading.add(c.id);
    try {
      await api(`${endpoint}/${c.id}/read`, { read, lastReply: c.replies.at(-1)?.id ?? 0 }, 'PUT');
      await refresh();
    } finally {
      reading.delete(c.id);
    }
  }

  return {
    mount(list, draw, reload) {
      render = draw;
      refresh = reload;
      for (const [value, label] of filters) {
        const tab = button(label, () => {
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
    opened(c) {
      mark(c, true).catch((error) => notice(error.message));
    },
    beforeRender() {
      if (document.activeElement !== text) return;
      const { selectionStart, selectionEnd } = text;
      return () => {
        if (text.isConnected) {
          text.focus({ preventScroll: true });
          text.setSelectionRange(selectionStart, selectionEnd);
        }
      };
    },
    decorate(row, preview, c) {
      row.dataset.read = c.isRead;
      const stamp = el('time', time(c.created));
      stamp.dateTime = c.created;
      const meta = el('span', null, 'comment-meta');
      meta.append(stamp, el('span', `V${version}`));
      preview.append(meta);
      const discussion = el('div', null, 'comment-discussion');
      for (const reply of c.replies) {
        const entry = el('div', null, 'thread-reply');
        entry.append(
          el('strong', signature(reply.author, reply.authorRemoved)),
          el('time', time(reply.created)),
          el('p', reply.body)
        );
        discussion.append(entry);
      }
      const actions = el('div', null, 'thread-actions');
      actions.append(button(c.isRead ? '标为未读' : '标为已读', () => mark(c, !c.isRead)));
      if (canComment) {
        const reply = button('回复', () => {
          if (submitting) return;
          replying = replying === c.id && form.isConnected ? null : c.id;
          const list = row.parentElement;
          render();
          if (replying) text.focus();
          else list.querySelector(`[data-comment-id="${c.id}"] .reply-toggle`)?.focus();
        });
        reply.setAttribute('aria-expanded', replying === c.id);
        reply.className = 'reply-toggle';
        actions.prepend(reply);
      }
      actions.prepend(el('small', `${c.replies.length} 条回复`));
      discussion.append(actions);
      if (replying === c.id) {
        text.value = drafts.get(c.id) || '';
        send.disabled = submitting || !text.value.trim();
        discussion.append(form);
      }
      row.append(discussion);
    }
  };
}
