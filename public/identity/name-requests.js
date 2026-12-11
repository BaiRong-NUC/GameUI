import { api, close, el, field, input, notice } from '../shared/ui.js';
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
