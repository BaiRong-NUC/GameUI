import { api, el, button, input, field, modal, form } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';

export function invite(pid, projectName) {
  const body = modal('邀请项目成员');
  const panel = el('div', null, 'project-invite');
  const context = el('p', null, 'invite-project-name');
  context.append(el('span', '加入项目', 'muted'), el('strong', projectName));
  const content = el('div', null, 'invite-content');
  panel.append(context, content);
  body.append(panel);

  const roles = el('fieldset', null, 'invite-roles');
  roles.append(el('legend', '项目角色'));
  for (const [value, description] of [
    ['designer', '上传设计稿，确认版本交付'],
    ['developer', '查看已交付画板，下载切图'],
    ['viewer', '浏览已交付的设计预览']
  ]) {
    const label = el('label');
    const radio = input('role', 'radio', value);
    radio.checked = value === 'designer';
    radio.setAttribute('aria-label', roleName[value]);
    label.append(el('strong', roleName[value]), el('span', description, 'muted'), radio);
    roles.append(label);
  }
  form(
    content,
    '生成邀请链接',
    async (data) => {
      const result = await api(`/projects/${pid}/invites`, Object.fromEntries(data));
      const url = new URL(location.pathname, location.origin);
      url.hash = 'invite=' + result.token;
      context.append(el('span', roleName[data.get('role')], 'invite-role-tag'));
      showInviteLink(content, url, '链接可使用一次，七天内有效。');
    },
    '生成中…'
  )(roles);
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
