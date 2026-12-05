import { $, api, el, button, select, modal, time } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';
import { existingAccountPicker } from './existing-account-picker.js';
import { invite } from './invite.js';

export async function members(pid) {
  const base = `/projects/${pid}`;
  const data = await api(base + '/members');
  const body = modal('项目成员管理');
  body.append(existingAccountPicker(base, data.members, () => members(pid)));
  for (const member of data.members) {
    const line = el('section', null, 'history-line member-row');
    const identity = el('div', null, 'member-identity');
    identity.append(
      el('strong', member.name),
      el('small', member.admin ? '全局管理员' : roleName[member.role])
    );
    line.append(identity);
    if (!member.admin) {
      const edit = el('div', null, 'member-edit');
      const role = select(
        Object.entries(roleName).filter(([value]) => value !== 'owner'),
        member.role
      );
      role.setAttribute('aria-label', member.name + '的项目角色');
      edit.append(
        role,
        button(
          '保存角色',
          async () => {
            await api(`${base}/members/${member.id}`, { role: role.value }, 'PATCH');
            await members(pid);
          },
          'primary'
        )
      );
      line.append(
        edit,
        button(
          '移出项目',
          async () => {
            if (!window.confirm(`移除 ${member.name} 对本项目的访问？`)) return;
            await api(`${base}/members/${member.id}`, null, 'DELETE');
            await members(pid);
          },
          'danger-action'
        )
      );
    }
    body.append(line);
  }
  body.append(el('h3', '待用邀请', 'invites-title'));
  if (!data.invites.length) body.append(el('p', '暂无待用邀请', 'muted'));
  for (const invite of data.invites) {
    const line = el('section', null, 'history-line invite-row');
    line.append(
      el('strong', `邀请 #${invite.id} · ${roleName[invite.role]}`),
      el('span', '到期 ' + time(invite.expires)),
      button('撤销邀请', async () => {
        await api(`${base}/invites/${invite.id}`, null, 'DELETE');
        await members(pid);
      })
    );
    body.append(line);
  }
}
