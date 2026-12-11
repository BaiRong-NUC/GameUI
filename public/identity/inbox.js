import { api, button, close, el, modal, notice, time } from '../shared/ui.js';
import { loadingState, loadFailure } from '../shared/loading.js';
import { avatar } from './avatars.js';

const labels = { requests: '改名请求', comments: '评论通知', updates: '更新通知' };

function notificationCard(item) {
  const card = el('article', null, 'inbox-item');
  const body = el('div', null, 'inbox-message');
  const comment = item.category === 'comments';
  const title = comment
    ? `${item.sender} 在${item.replyId ? '回复' : '评论'}中提到了你`
    : item.board
      ? `${item.sender} 请你查看画板「${item.boardName}」`
      : `${item.sender} 更新了「${item.title}」`;
  const meta = el('div', null, 'inbox-meta');
  meta.append(
    el(
      'span',
      [item.project, item.board && (comment ? item.boardName : item.title)]
        .filter(Boolean)
        .join(' / ')
    ),
    el('time', time(item.created))
  );
  body.append(meta, el('h3', title));
  if (item.note) body.append(el('p', item.note, 'inbox-note'));
  if (item.canView) {
    const params = new URLSearchParams({ project: item.pid, doc: item.doc, version: item.release });
    if (item.board) params.set('board', item.board);
    if (comment) {
      params.set('comment', item.commentId);
      if (item.replyId) params.set('reply', item.replyId);
    }
    const link = el('a', comment ? '查看评论' : item.board ? '查看画板' : '查看设计', 'inbox-link');
    link.href = `?${params}`;
    body.append(link);
  } else body.append(el('small', '交付确认后可查看设计', 'muted'));
  card.append(avatar({ id: item.senderId, name: item.sender }), body);
  return card;
}

function requestCard(item, decide) {
  const card = el('article', null, 'inbox-item');
  const body = el('div', null, 'inbox-message');
  const actions = el('div', null, 'name-request-actions');
  for (const [status, label] of [
    ['rejected', '拒绝'],
    ['approved', '同意']
  ]) {
    actions.append(
      button(
        label,
        async () => {
          for (const control of actions.children) control.disabled = true;
          try {
            await decide(item, status);
          } finally {
            for (const control of actions.children) control.disabled = false;
          }
        },
        status === 'approved' ? 'primary' : ''
      )
    );
  }
  const meta = el('div', null, 'inbox-meta');
  meta.append(el('span', '申请修改显示名'), el('time', time(item.created)));
  body.append(meta, el('h3', `${item.original} → ${item.requested}`), actions);
  card.append(avatar({ id: item.uid, name: item.original }), body);
  return card;
}

export function openInbox(admin, refreshBadge) {
  const panel = el('section', null, 'workspace-inbox');
  modal(admin ? '管理员信箱' : '信箱').append(panel);
  const tabs = el('div', null, 'inbox-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', '通知分类');
  const list = el('div', null, 'inbox-list');
  const categories = admin ? ['requests', 'comments', 'updates'] : ['comments', 'updates'];
  const items = { requests: [], comments: [], updates: [] };
  const pendingReads = new Set();
  let active,
    ticket = 0;
  const visible = () => panel.isConnected && panel.closest('dialog').open;
  async function decide(item, status) {
    await api(`/settings/inbox/${item.id}`, { status });
    notice(status === 'approved' ? `已改名为 ${item.requested}` : '已拒绝申请');
    if (visible()) {
      await panel.refresh();
      if (visible() && active === 'requests' && !items.requests.length) close();
    }
    await refreshBadge();
  }
  const unread = (key) =>
    key === 'requests' ? items.requests.length : items[key].filter((i) => !i.isRead).length;
  function drawTabs() {
    for (const tab of tabs.children) {
      const key = tab.dataset.category;
      const count = unread(key);
      tab.setAttribute('aria-pressed', String(key === active));
      tab.setAttribute(
        'aria-description',
        key === 'requests' ? `${count} 条待处理` : `${count} 条未读`
      );
      const badge = tab.lastChild;
      badge.hidden = !count;
      badge.textContent = count > 99 ? '99+' : count;
    }
  }
  async function display() {
    drawTabs();
    const entries = items[active];
    list.replaceChildren(
      ...entries.map((i) => (active === 'requests' ? requestCard(i, decide) : notificationCard(i)))
    );
    if (!entries.length) {
      const empty = el('div', null, 'inbox-empty');
      empty.append(
        el('i', null, 'inbox-icon'),
        el('span', active === 'requests' ? '暂无待审核的改名申请' : `暂无${labels[active]}`)
      );
      list.append(empty);
    }
    if (active === 'requests' || document.hidden) return;
    const jobs = entries
      .filter((i) => i.job && !i.isRead && !pendingReads.has(i.job))
      .map((i) => i.job);
    if (!jobs.length) return;
    const read = new Set(jobs);
    const category = active;
    for (const id of jobs) pendingReads.add(id);
    try {
      await api('/me/design-updates/read', { jobs }, 'PUT');
      for (const i of items[category]) if (read.has(i.job)) i.isRead = true;
      if (visible()) drawTabs();
      await refreshBadge();
    } finally {
      for (const id of jobs) pendingReads.delete(id);
    }
  }
  for (const key of categories) {
    const tab = button(labels[key], () => {
      active = key;
      list.scrollTop = 0;
      return display();
    });
    tab.dataset.category = key;
    tab.setAttribute('aria-label', labels[key]);
    const count = el('small');
    count.hidden = true;
    tab.append(count);
    tabs.append(tab);
  }
  panel.append(tabs, list);
  list.append(loadingState('正在加载信箱…', true));
  panel.refresh = async () => {
    const request = ++ticket;
    try {
      const [requests, notifications] = await Promise.all([
        admin ? api('/settings/inbox') : [],
        api('/me/design-updates')
      ]);
      if (!visible() || request !== ticket) return;
      items.requests = requests;
      items.comments = notifications.filter((i) => i.category === 'comments');
      items.updates = notifications.filter((i) => i.category !== 'comments');
      active ??=
        categories.find((key) => unread(key)) ??
        categories.find((key) => items[key].length) ??
        categories[0];
      await display();
    } catch (error) {
      if (visible() && request === ticket)
        list.replaceChildren(loadFailure(error.message, panel.refresh));
    }
  };
  return panel.refresh();
}

export function refreshOpenInbox() {
  return document.querySelector('dialog[open] .workspace-inbox')?.refresh();
}
