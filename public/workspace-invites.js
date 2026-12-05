import { api, button, el, field, form, input, modal } from './ui.js';
import { showInviteLink } from './actions.js';

export function inviteToWorkspace() {
  const body = modal('邀请注册工作台');
  body.append(el('p', '受邀者可注册一个工作台账号。由项目管理员另行分配项目和角色。'));
  form(
    body,
    '生成注册链接',
    async () => {
      const { token } = await api('/workspace-invites', {});
      const url = new URL(location.pathname, location.origin);
      url.hash = 'workspace-invite=' + token;
      showInviteLink(body, url, '请将链接发给受邀者。链接可使用一次，七天内有效。');
    },
    '生成中…'
  );
}

export async function registerWorkspaceAccount(panel, token, user, boot) {
  const endpoint = '/workspace-invites/' + encodeURIComponent(token);
  const finish = () => {
    window.history.replaceState(null, '', location.pathname);
    return boot();
  };
  panel.append(el('h2', '注册工作台账号'));
  try {
    await api(endpoint);
  } catch (error) {
    panel.append(el('p', error.message, 'error'), button('返回工作台', finish));
    return;
  }
  if (user) {
    panel.append(
      el('p', `当前已登录 ${user.name}。请先退出，再用邀请注册新账号。`),
      button('退出并注册', async () => {
        await api('/logout', {});
        await boot();
      })
    );
    return;
  }
  panel.append(el('p', '注册后可登录工作台。项目管理员会为你分配项目和角色。', 'muted'));
  const name = input('name'),
    password = input('password', 'password');
  name.required = password.required = true;
  name.maxLength = 120;
  name.autocomplete = 'username';
  password.autocomplete = 'new-password';
  password.minLength = 10;
  password.maxLength = 128;
  password.placeholder = '至少 10 个字符';
  form(panel, '注册并进入工作台', async (data) => {
    await api(endpoint + '/accept', Object.fromEntries(data));
    await finish();
  })(field('账号', name), field('密码', password));
}
