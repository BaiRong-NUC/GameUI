import { api, button, close, el, modal, notice, time } from '../shared/ui.js';
import { loadingState, loadFailure } from '../shared/loading.js';
import { avatar } from './avatars.js';
import { inboxFilters } from './inbox-filters.js';
import { openPluginDownload } from '../imports/plugin-download.js';

const labels = { requests: '改名请求', comments: '评论通知', updates: '更新通知' };

function senderMark(item) {
  if (item.pluginVersion) return el('span', 'Ps', 'plugin-mark');
  return avatar({ id: item.senderId, name: item.sender });
}

function notificationMessage(item) {
  const body = el('div', null, 'inbox-message');
  const comment = item.category === 'comments';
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
  body.append(meta);
  if (comment) {
    body.append(el('p', item.note, 'inbox-comment-text'));
  } else if (item.workspaceUpdate || item.pluginVersion) {
    body.append(el('h3', item.title), el('p', item.note, 'inbox-note'));
  } else {
    const title = item.board
      ? `${item.sender} 请你查看画板「${item.boardName}」`
      : `${item.sender} 更新了「${item.title}」`;
    body.append(el('h3', title));
    if (item.note) body.append(el('p', item.note, 'inbox-note'));
  }
  return body;
}

function notificationCard(item, dismiss) {
  const card = el('article', null, 'inbox-item');
  const body = notificationMessage(item);
  const actions = el('div', null, 'inbox-actions');
  if (item.pluginVersion) {
    actions.append(button('下载最新版插件', openPluginDownload, 'text-link inbox-link'));
  } else if (item.canView) {
    const comment = item.category === 'comments';
    const params = new URLSearchParams({ project: item.pid, doc: item.doc, version: item.release });
    if (item.board) params.set('board', item.board);
    if (comment) {
      params.set('comment', item.commentId);
      if (item.replyId) params.set('reply', item.replyId);
    }
    const link = el('a', comment ? '查看评论' : item.board ? '查看画板' : '查看设计', 'inbox-link');
    if (comment) link.classList.add('inbox-comment-link');
    link.href = `?${params}`;
    actions.append(link);
  } else if (!item.workspaceUpdate) actions.append(el('small', '当前无法查看此设计', 'muted'));
  const remove = button('删除通知', () => dismiss(item), 'inbox-dismiss');
  remove.dataset.dismissJob = item.job;
  actions.append(remove);
  body.append(actions);
  card.append(senderMark(item), body);
  return card;
}

function confirmDismiss(panel, item, afterDelete) {
  const dialog = el('dialog', null, 'inbox-confirm');
  const title = el('h2', '删除这条通知？');
  title.id = 'inbox-confirm-title';
  const impact = el('p', '仅从你的信箱中移除。', 'muted');
  impact.id = 'inbox-confirm-impact';
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-labelledby', title.id);
  dialog.setAttribute('aria-describedby', impact.id);
  const preview = el('div', null, 'inbox-confirm-preview');
  preview.append(senderMark(item), notificationMessage(item));
  const error = el('p', '', 'error');
  error.setAttribute('role', 'alert');
  const actions = el('div', null, 'dialog-actions');
  const cancel = button('取消', () => dialog.close());
  cancel.autofocus = true;
  const confirm = button(
    '确认删除',
    async () => {
      confirm.disabled = cancel.disabled = true;
      confirm.textContent = '正在删除…';
      error.textContent = '';
      try {
        await api(`/me/design-updates/${encodeURIComponent(item.job)}`, null, 'DELETE');
      } catch (reason) {
        error.textContent = reason.message;
        confirm.textContent = '确认删除';
        confirm.disabled = cancel.disabled = false;
        confirm.focus();
        return;
      }
      dialog.close();
      await afterDelete();
    },
    'danger-confirm'
  );
  dialog.oncancel = (event) => {
    if (confirm.disabled) event.preventDefault();
  };
  dialog.onclose = () => {
    dialog.remove();
    if (!confirm.disabled && panel.closest('dialog[open]')) {
      const trigger = panel.querySelector(`[data-dismiss-job="${CSS.escape(item.job)}"]`);
      (trigger ?? panel.querySelector('[aria-pressed="true"]'))?.focus();
    }
  };
  actions.append(cancel, confirm);
  dialog.append(title, impact, preview, error, actions);
  panel.append(dialog);
  dialog.showModal();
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
  const filters = inboxFilters(() => {
    list.scrollTop = 0;
    return display();
  });
  filters.controls.hidden = true;
  const categories = admin ? ['requests', 'comments', 'updates'] : ['comments', 'updates'];
  const items = { requests: [], comments: [], updates: [] };
  const pendingReads = new Set();
  let active,
    ticket = 0;
  const visible = () => panel.isConnected && panel.closest('dialog').open;
  function dismiss(item) {
    confirmDismiss(panel, item, async () => {
      notice('已从我的信箱删除');
      if (visible()) {
        await panel.refresh();
        if (visible() && document.activeElement === document.body)
          tabs.querySelector('[aria-pressed="true"]')?.focus();
      }
      await refreshBadge();
    });
  }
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
    const entries = filters.filter(items[active]);
    list.replaceChildren(
      ...entries.map((i) =>
        active === 'requests' ? requestCard(i, decide) : notificationCard(i, dismiss)
      )
    );
    if (!entries.length) {
      const empty = el('div', null, 'inbox-empty');
      empty.append(
        el('i', null, 'inbox-icon'),
        el(
          'span',
          items[active].length
            ? '没有符合条件的结果'
            : active === 'requests'
              ? '暂无待审核的改名申请'
              : `暂无${labels[active]}`
        )
      );
      if (items[active].length)
        empty.append(
          button('清除筛选', () => {
            filters.reset();
            return display();
          })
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
      if (active !== key) filters.reset();
      active = key;
      filters.update(active, items[active]);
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
  panel.append(tabs, filters.controls, list);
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
      filters.update(active, items[active]);
      filters.controls.hidden = false;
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
