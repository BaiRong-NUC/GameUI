import { api, el, button, input, field, select, modal, form } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';

export function invite(pid, projectName) {
  const body = modal('邀请项目成员'),
    role = select(Object.entries(roleName).filter(([k]) => k !== 'owner'));
  role.name = 'role';
  if (projectName) body.append(el('p', '加入项目 · ' + projectName));
  form(
    body,
    '生成邀请链接',
    async (data) => {
      const result = await api(`/projects/${pid}/invites`, Object.fromEntries(data));
      const url = new URL(location.pathname, location.origin);
      url.hash = 'invite=' + result.token;
      showInviteLink(body, url, '将链接发给成员，由本人设置密码。链接可使用一次，七天内有效。');
    },
    '生成中…'
  )(field('项目角色', role));
}
export function showInviteLink(body, url, message) {
  const box = input('url', 'text', url.href);
  box.readOnly = true;
  const feedback = el('p', '', 'muted');
  feedback.setAttribute('role', 'status');
  const copy = button(
    '复制链接',
    async () => {
      try {
        if (navigator.clipboard) await navigator.clipboard.writeText(box.value);
        else {
          box.select();
          if (!document.execCommand('copy')) throw Error();
        }
        copy.textContent = '已复制';
        feedback.textContent = '链接已复制';
      } catch {
        box.focus();
        box.select();
        feedback.textContent = '复制失败，请手动复制已选中的链接。';
      }
    },
    'primary'
  );
  body.replaceChildren(el('p', message), field('邀请链接', box), copy, feedback);
  copy.focus();
}
