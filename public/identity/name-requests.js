import { api, button, close, el, field, input, modal, notice, time } from '../shared/ui.js';
import { actionDialog, dialogForm } from '../shared/action-dialog.js';
import { avatar } from './avatars.js';

export async function requestName(user, refresh) {
  const request = user.admin ? null : (await api('/me/name-request')).request;
  const body = actionDialog(user.admin ? '修改显示名' : '申请改名');
  const identity = el('div', null, 'rename-identity');
  const details = el('div');
  details.append(el('small', '当前显示名', 'muted'), el('strong', user.name));
  identity.append(avatar(user), details);
  body.append(identity);
  if (request) {
    const labels = { pending: '等待管理员审核', approved: '已同意', rejected: '已拒绝' };
    body.append(el('p', `${request.requested} · ${labels[request.status]}`, 'muted'));
    if (request.status === 'pending') return;
  }
  const name = input('name', 'text', user.name);
  name.required = true;
  name.maxLength = 120;
  const hint = el(
    'p',
    `${user.admin ? '保存' : '管理员同意'}后，请用新名字和原密码登录。旧名字可供他人注册。`,
    'rename-hint'
  );
  dialogForm(
    body,
    [field('新显示名', name), hint],
    user.admin ? '保存' : '发送申请',
    user.admin ? '保存中…' : '发送中…',
    async (values) => {
      const result = await api('/me/name-request', { name: values.get('name') });
      close();
      notice(result.status === 'approved' ? '显示名已更新' : '改名申请已发送至管理员信箱');
      if (result.status === 'approved') await refresh();
    }
  );
  name.focus();
  name.select();
}

export async function nameInbox(refresh, admin) {
  const panel = el('section', null, 'workspace-inbox');
  modal(admin ? '管理员信箱' : '信箱').append(panel);
  let ticket = 0;
  panel.refresh = async () => {
    const request = ++ticket;
    const [requests, updates] = await Promise.all([
      admin ? api('/settings/inbox') : [],
      api('/me/design-updates')
    ]);
    if (request !== ticket || !panel.isConnected || !panel.closest('dialog')?.open) return;
    const body = document.createDocumentFragment();
    for (const update of updates) {
      const card = el('article', null, 'name-inbox');
      card.append(
        el('small', `${update.project} · ${time(update.created)}`, 'muted'),
        el(
          'h3',
          update.board
            ? `${update.sender} 请你查看画板「${update.boardName}」`
            : `${update.sender} 更新了「${update.title}」`
        )
      );
      if (update.board) card.append(el('small', update.title, 'muted'));
      if (update.note) {
        const note = el('p', update.note);
        note.style.whiteSpace = 'pre-wrap';
        note.style.overflowWrap = 'anywhere';
        card.append(note);
      }
      if (update.canView) {
        const link = el('a', update.board ? '查看画板' : '查看设计');
        const params = new URLSearchParams({
          project: update.pid,
          doc: update.doc,
          version: update.release
        });
        if (update.board) params.set('board', update.board);
        link.href = `?${params}`;
        card.append(link);
      } else card.append(el('small', '交付确认后可查看设计', 'muted'));
      body.append(card);
    }
    const list = el('div', null, 'name-inbox');
    body.append(list);
    const empty = () => list.append(el('p', '暂无待审核的改名申请', 'muted'));
    if (!requests.length && admin) empty();
    if (!admin && !updates.length) list.append(el('p', '暂无项目更新', 'muted'));
    for (const r of requests) {
      const card = el('article'),
        actions = el('div', null, 'name-request-actions');
      card.append(
        el('small', `改名申请 · ${time(r.created)}`, 'muted'),
        el('h3', `${r.original} → ${r.requested}`),
        actions
      );
      async function decide(status) {
        await api(`/settings/inbox/${r.id}`, { status });
        card.remove();
        if (!list.children.length) empty();
        notice(status === 'approved' ? `已改名为 ${r.requested}` : '已拒绝申请');
        await refresh();
      }
      actions.append(
        button('拒绝', () => decide('rejected')),
        button('同意', () => decide('approved'), 'primary')
      );
      list.append(card);
    }
    panel.replaceChildren(body);
  };
  return panel.refresh();
}

export function refreshOpenInbox() {
  return document.querySelector('dialog[open] .workspace-inbox')?.refresh();
}
