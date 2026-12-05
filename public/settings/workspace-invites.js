import { api, form } from '../shared/ui.js';
import { invitePanel, inviteTerms, showInviteLink } from './invite.js';

export function inviteToWorkspace() {
  const { content } = invitePanel(
    '邀请注册工作台',
    '受邀者可通过链接创建账号。注册后，由项目管理员分配项目和角色。'
  );
  form(
    content,
    '生成注册链接',
    async () => {
      const { token } = await api('/workspace-invites', {});
      const url = new URL(location.pathname, location.origin);
      url.hash = 'workspace-invite=' + token;
      showInviteLink(content, url);
    },
    '生成中…'
  )(inviteTerms());
}
