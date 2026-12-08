import { api, button, close, el, field, form, input, modal, notice, time } from '../shared/ui.js';

export async function requestName(user) {
  const { request } = await api('/me/name-request');
  const body = modal('申请改名');
  body.append(el('p', `当前显示名 · ${user.name}`));
  if (request) {
    const labels = { pending: '等待管理员审核', approved: '已同意', rejected: '已拒绝' };
    body.append(el('p', `${request.requested} · ${labels[request.status]}`, 'muted'));
    if (request.status === 'pending') return;
  }
  const name = input('name');
  name.required = true;
  name.maxLength = 120;
  form(body, '发送申请', async values => {
    await api('/me/name-request', { name: values.get('name') });
    close();
    notice('改名申请已发送至管理员信箱');
  })(field('新显示名', name), el('p', '管理员同意后生效，登录时仍使用原账号。', 'muted'));
}

export async function nameInbox(refresh) {
  const requests = await api('/settings/inbox');
  const body = modal('管理员信箱');
  const list = el('div', null, 'name-inbox');
  body.append(list);
  const empty = () => list.append(el('p', '暂无待审核的改名申请', 'muted'));
  if (!requests.length) empty();
  for (const r of requests) {
    const card = el('article'), actions = el('div', null, 'dialog-actions');
    card.append(el('small', `改名申请 · ${time(r.created)}`, 'muted'), el('h3', `${r.original} → ${r.requested}`), actions);
    async function decide(status) {
      await api(`/settings/inbox/${r.id}`, { status });
      card.remove();
      if (!list.children.length) empty();
      notice(status === 'approved' ? `已改名为 ${r.requested}` : '已拒绝申请');
      await refresh();
    }
    actions.append(button('拒绝', () => decide('rejected')), button('同意', () => decide('approved'), 'primary'));
    list.append(card);
  }
}
