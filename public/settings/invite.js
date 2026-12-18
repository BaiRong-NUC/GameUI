import { api, el, button, input, field, modal, form } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';

export function invitePanel(title, description) {
  const body = modal(title);
  const panel = el('div', null, 'member-invite');
  const context = el('p', description, 'invite-context');
  const content = el('div', null, 'invite-content');
  panel.append(context, content);
  body.append(panel);
  return { context, content };
}

export function invite(pid, projectName, onCreated) {
  const { context, content } = invitePanel('邀请项目成员', '加入项目 · ');
  context.append(el('strong', projectName));

  const roles = el('fieldset', null, 'invite-roles');
  roles.append(el('legend', '项目角色'));
  const options = el('div', null, 'invite-role-options');
  const hint = el('p', '', 'invite-role-description');
  hint.setAttribute('aria-live', 'polite');
  for (const [value, description] of [
    ['designer', '上传设计稿，确认版本交付'],
    ['developer', '查看和评论画板，可下载已发布版本的切图、切图包和 Unity 布局'],
    ['viewer', '查看和评论草稿及已发布画板']
  ]) {
    const label = el('label');
    const radio = input('role', 'radio', value);
    radio.checked = value === 'designer';
    radio.setAttribute('aria-label', roleName[value]);
    if (radio.checked) hint.textContent = description;
    radio.onchange = () => {
      hint.textContent = description;
    };
    label.append(radio, el('span', roleName[value]));
    options.append(label);
  }
  roles.append(options, hint);
  form(
    content,
    '生成邀请链接',
    async (data) => {
      const result = await api(`/projects/${pid}/invites`, Object.fromEntries(data));
      const url = new URL(location.pathname, location.origin);
      url.hash = 'invite=' + result.token;
      context.append(' · ' + roleName[data.get('role')]);
      showInviteLink(content, url);
      await onCreated?.();
    },
    '生成中…'
  )(roles, inviteTerms());
}
export function inviteTerms() {
  return el('small', '7 天有效 · 限用一次', 'invite-terms');
}
export function showInviteLink(body, url) {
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
  body.replaceChildren(field('邀请链接', box), inviteTerms(), copy, feedback);
  copy.focus();
}
