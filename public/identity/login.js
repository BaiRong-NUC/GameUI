import { api, el, button, input, field, form, brand } from '../shared/ui.js';
import { roleName } from './roles.js';
import { registerWorkspaceAccount } from './registration.js';

export function auth({ root, session, invitation, registrationToken, user, boot, inviteToken }) {
  root.replaceChildren();
  const wrap = el('div', null, 'auth-wrap'),
    poster = el('section', null, 'auth-poster'),
    panel = el('div', null, 'auth-panel');
  poster.append(brand(), el('h1', '设计交付\n工作台'), el('p', '画板预览 / 图层标注 / 版本交付'));
  const illustration = el('div', null, 'auth-illustration');
  illustration.setAttribute('aria-hidden', 'true');
  poster.append(illustration);
  if (invitation) {
    wrap.classList.add('project-invite');
    panel.append(el('span', '项目邀请', 'invite-kicker'));
    poster.querySelector('h1').textContent = '设计交付工作台';
  }
  wrap.append(poster, panel);
  root.append(wrap);
  if (registrationToken) return registerWorkspaceAccount(panel, registrationToken, user, boot);
  const title = invitation
    ? '加入 ' + invitation.name
    : session.setup
      ? '创建管理员账号'
      : '登录工作台';
  panel.append(
    el('h2', title),
    el(
      'p',
      invitation
        ? `项目权限 · ${roleName[invitation.role]}`
        : session.setup
          ? '首次启动，请设置此工作台的管理员账号。'
          : '使用你的项目账号继续。',
      'muted'
    )
  );
  const enter = async (data) => {
    if (invitation) {
      const joined = await api('/invites/' + inviteToken + '/accept', data);
      window.history.replaceState(null, '', location.pathname + '?project=' + joined.project);
    } else await api(session.setup ? '/setup' : '/login', data);
    await boot();
  };
  if (invitation && user) {
    panel.append(button(`以 ${user.name} 加入`, () => enter({}), 'primary'));
    return;
  }
  const name = input('name'),
    password = input('password', 'password');
  name.required = password.required = true;
  name.autocomplete = 'username';
  password.autocomplete = invitation || session.setup ? 'new-password' : 'current-password';
  if (invitation || session.setup) {
    password.placeholder = '输入密码';
  }
  let login = false;
  form(panel, invitation ? '设置密码并加入' : session.setup ? '建立工作台' : '登录', (v) => {
    const data = Object.fromEntries(v);
    if (login) data.mode = 'login';
    return enter(data);
  })(field('账号', name), field('密码', password));
  if (!invitation) return;

  const modes = el('div', null, 'invite-modes');
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', '加入方式');
  const submit = name.form.querySelector('[type=submit]');
  for (const [index, label] of ['创建账号', '使用已有账号'].entries()) {
    const existing = index === 1;
    const choice = button(label, () => {
      if (login === existing || submit.disabled) return;
      login = existing;
      for (const item of modes.children) item.setAttribute('aria-pressed', item === choice);
      modes.classList.toggle('existing', login);
      password.value = '';
      password.autocomplete = login ? 'current-password' : 'new-password';
      password.placeholder = login ? '输入已有账号的密码' : '输入密码';
      submit.textContent = login ? '登录并加入' : '设置密码并加入';
      name.form.querySelector('.error').textContent = '';
    });
    choice.setAttribute('aria-pressed', !existing);
    modes.append(choice);
  }
  name.form.before(modes);
}
