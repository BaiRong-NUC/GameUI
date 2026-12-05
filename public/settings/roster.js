import { api, button, el, handle, notice, select, time } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';
import { avatar, roleBadges } from '../identity/avatars.js';
import { existingAccountPicker } from './existing-account-picker.js';

export function projectRolePicker(pid, uid, currentRole, label, reload) {
  const picker = select(
    Object.entries(roleName).filter(([value]) => value !== 'owner' || currentRole === 'owner'),
    currentRole
  );
  picker.className = 'project-role-picker';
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

function confirmMemberRemoval(member, projectName, remove, reload) {
  const dialog = el('dialog', null, 'member-removal');
  const title = el('h2', '移出项目成员');
  title.id = 'member-removal-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const person = el('div', null, 'removal-person');
  const details = el('div');
  details.append(
    el('strong', member.name),
    el('small', `${projectName} · ${roleName[member.role]}`, 'muted')
  );
  person.append(avatar(member), details);
  const impact = el(
    'p',
    '移出后，该成员将失去此项目的访问权限。已创建的设计文件和历史署名会保留。'
  );
  impact.id = 'member-removal-impact';
  dialog.setAttribute('aria-describedby', impact.id);
  const error = el('p', '', 'error');
  error.setAttribute('role', 'alert');
  const actions = el('div', null, 'removal-actions');
  const cancel = button('取消', () => dialog.close());
  cancel.autofocus = true;
  const confirm = button(
    '确认移出',
    async () => {
      confirm.disabled = true;
      confirm.textContent = '正在移出…';
      cancel.disabled = true;
      error.textContent = '';
      try {
        await remove();
      } catch (reason) {
        error.textContent = reason.message;
        confirm.textContent = '确认移出';
        cancel.disabled = confirm.disabled = false;
        confirm.focus();
        return;
      }
      dialog.close();
      await reload();
      notice(`已将 ${member.name} 移出项目`);
    },
    'danger-confirm'
  );
  dialog.oncancel = (event) => {
    if (confirm.disabled) event.preventDefault();
  };
  dialog.onclose = () => dialog.remove();
  actions.append(cancel, confirm);
  dialog.append(title, person, impact, error, actions);
  document.body.append(dialog);
  dialog.showModal();
}

export function memberList(pid, data, reload, projectName = '当前项目') {
  const base = `/projects/${pid}`;
  const body = el('div', null, 'project-roster');
  const title = el('h3', '项目成员');
  title.append(el('span', data.members.length, 'settings-count'));
  const headings = el('div', null, 'member-table-head');
  for (const label of ['成员', '项目分工', '管理身份', '操作']) headings.append(el('span', label));
  body.append(title, headings);
  for (const member of data.members) {
    const line = el('section', null, 'history-line member-row');
    const identity = el('div', null, 'member-identity');
    identity.append(...roleBadges(member.admin, member.role === 'owner' || member.isLead));
    if (!identity.childElementCount) identity.textContent = '—';
    const person = el('div', null, 'roster-person');
    person.append(avatar(member), el('strong', member.name));
    line.append(person);
    if (!member.admin) {
      const edit = el('div', null, 'member-edit');
      edit.append(
        projectRolePicker(pid, member.id, member.role, member.name + '的项目角色', reload)
      );
      line.append(
        edit,
        identity,
        button(
          '移出项目',
          () =>
            confirmMemberRemoval(
              member,
              projectName,
              () => api(`${base}/members/${member.id}`, null, 'DELETE'),
              reload
            ),
          'danger-action'
        )
      );
    } else line.append(el('span', '—', 'muted'), identity, el('span', '—', 'muted'));
    body.append(line);
  }
  body.append(existingAccountPicker(base, data.members, reload));
  const invitesTitle = el('h3', '待用邀请', 'invites-title');
  invitesTitle.append(el('span', data.invites.length, 'settings-count'));
  body.append(invitesTitle);
  if (!data.invites.length) body.append(el('p', '暂无待用邀请', 'muted'));
  for (const invite of data.invites) {
    const line = el('section', null, 'history-line invite-row');
    line.append(
      el('strong', `邀请 #${invite.id} · ${roleName[invite.role]}`),
      el('span', '到期 ' + time(invite.expires)),
      button('撤销邀请', async () => {
        await api(`${base}/invites/${invite.id}`, null, 'DELETE');
        notice(`已撤销邀请 #${invite.id}`);
        await reload();
      })
    );
    body.append(line);
  }
  return body;
}
