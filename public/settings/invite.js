import { api, el, notice, button, input, field, select, modal, form } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';

export function invite(pid) {
  const body = modal('邀请项目成员'),
    role = select(Object.entries(roleName).filter(([k]) => k !== 'owner'));
  role.name = 'role';
  form(body, '生成邀请链接', async (data) => {
    const result = await api(`/projects/${pid}/invites`, Object.fromEntries(data));
    const url = new URL(location.pathname, location.origin);
    url.hash = 'invite=' + result.token;
    showInviteLink(body, url, '将链接发给成员，由本人设置密码。链接可使用一次，七天内有效。');
  })(field('项目角色', role));
}
export function showInviteLink(body, url, message) {
  const box = input('url', 'text', url.href);
  box.readOnly = true;
  body.replaceChildren(
    el('p', message),
    field('邀请链接', box),
    button(
      '复制链接',
      async () => {
        box.select();
        if (navigator.clipboard) await navigator.clipboard.writeText(box.value);
        else document.execCommand('copy');
        notice('已复制邀请链接');
      },
      'primary'
    )
  );
}
