import { api, el, button, input, field, modal, close, form, brand } from '../shared/ui.js';
import { roleName } from './roles.js';
import { registerWorkspaceAccount } from './registration.js';

export function auth({
  root,
  session,
  invitation,
  registrationToken,
  user,
  state,
  boot,
  inviteToken
}) {
  root.replaceChildren();
  const wrap = el('div', null, 'auth-wrap'),
    poster = el('section', null, 'auth-poster'),
    panel = el('div', null, 'auth-panel');
  poster.append(brand(), el('h1', '设计交付\n工作台'), el('p', '画板预览 / 图层标注 / 版本交付'));
  const illustration = el('div', null, 'auth-illustration');
  illustration.setAttribute('aria-hidden', 'true');
  poster.append(illustration);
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
      Object.assign(state, {
        project: joined.project,
        doc: null,
        release: null,
        board: null,
        tab: 'board'
      });
      window.history.replaceState(null, '', location.pathname + location.search);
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
    password.minLength = 10;
    password.placeholder = '至少 10 个字符';
  }
  form(panel, invitation ? '设置密码并加入' : session.setup ? '建立工作台' : '登录', (v) =>
    enter(Object.fromEntries(v))
  )(field('账号', name), field('密码', password));
  if (invitation)
    panel.append(
      button(
        '使用已有账号加入',
        () => {
          const body = modal('登录已有账号'),
            n = input('name'),
            p = input('password', 'password');
          n.required = p.required = true;
          form(body, '登录并加入', async (v) => {
            await api('/login', Object.fromEntries(v));
            close();
            await enter({});
          })(field('账号', n), field('密码', p));
        },
        'text-link'
      )
    );
}
