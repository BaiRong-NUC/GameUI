import { api, button, el, handle, notice, select, time } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';
import { roleBadges } from '../identity/avatars.js';
import { existingAccountPicker } from './existing-account-picker.js';

export function projectRolePicker(pid, uid, currentRole, label, reload) {
  const picker = select(
    Object.entries(roleName).filter(([value]) => value !== 'owner' || currentRole === 'owner'),
    currentRole
  );
  picker.querySelector('[value=owner]')?.setAttribute('disabled', '');
  picker.setAttribute('aria-label', label);
  picker.onchange = handle(async () => {
    picker.disabled = true;
    try {
      await api(`/projects/${pid}/members/${uid}`, { role: picker.value }, 'PATCH');
    } catch (error) {
      picker.value = currentRole;
      throw error;
    } finally {
      picker.disabled = false;
    }
    currentRole = picker.value;
    notice(`${label}已保存`);
    await reload();
  });
  return picker;
}

export function memberList(pid, data, reload) {
  const base = `/projects/${pid}`;
  const body = el('div', null, 'project-roster');
  body.append(existingAccountPicker(base, data.members, reload));
  for (const member of data.members) {
    const line = el('section', null, 'history-line member-row');
    const identity = el('div', null, 'member-identity');
    identity.append(el('strong', member.name));
    if (!member.admin && member.role !== 'owner')
      identity.append(el('small', roleName[member.role]));
    identity.append(...roleBadges(member.admin, member.role === 'owner' || member.isLead));
    line.append(identity);
    if (!member.admin) {
      const edit = el('div', null, 'member-edit');
      edit.append(
        projectRolePicker(pid, member.id, member.role, member.name + '的项目角色', reload)
      );
      line.append(
        edit,
        button(
          '移出项目',
          async () => {
            if (!window.confirm(`将 ${member.name} 移出本项目？已创建设计文件和历史署名会保留。`))
              return;
            await api(`${base}/members/${member.id}`, null, 'DELETE');
            await reload();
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
        await reload();
      })
    );
    body.append(line);
  }
  return body;
}
