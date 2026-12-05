import { api, el, modal, form } from '../shared/ui.js';
import { showInviteLink } from './invite.js';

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
