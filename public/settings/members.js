import { api, button, close, el, form, input, notice } from '../shared/ui.js';
import { avatar, openProjectPeople, roleBadges } from '../identity/avatars.js';
import { invite } from './invite.js';
import { inviteToWorkspace } from './workspace-invites.js';
import { memberList, projectRolePicker } from './roster.js';
import { resetPassword } from './reset-password.js';
import { managedProjectPicker } from './project-picker.js';
import { roleGuide } from './role-guide.js';
import { actionDialog } from '../shared/action-dialog.js';

export function memberSettings(
  user,
  projects,
  initialId,
  projectLabel,
  refreshProjects,
  preferences
) {
  const panel = el('section', null, 'member-settings');
  const heading = el('header', null, 'settings-heading');
  const title = el('div');
  title.append(el('p', '设置', 'eyebrow'), el('h1', '成员管理'));
  heading.append(title);
  panel.append(heading, roleGuide());
  const columns = el(
    'div',
    null,
    user.admin ? 'settings-columns with-directory' : 'settings-columns'
  );
  panel.append(columns);
  const directory = el('section', null, 'settings-section');
  const accounts = el('div', null, 'account-list');
  const count = el('span', '', 'settings-count');
  const search = input('accountSearch', 'search');
  search.placeholder = '搜索账号';
  search.setAttribute('aria-label', search.placeholder);
  const empty = el('p', '没有匹配的账号', 'muted');
  function filterAccounts() {
    const query = search.value.trim().toLocaleLowerCase();
    let visible = 0;
    for (const card of accounts.querySelectorAll('.account-card')) {
      card.hidden = !card.dataset.name.includes(query);
      if (!card.hidden) visible++;
    }
    empty.hidden = visible > 0;
  }
  search.oninput = filterAccounts;
  let directoryRequest = 0,
    accountsSignature;
  function removeAccount(account) {
    const body = actionDialog('移出工作台');
    const person = el('div', null, 'workspace-removal-person');
    person.append(avatar(account), el('strong', account.name));
    const actions = el('div', null, 'dialog-actions');
    body.append(
      person,
      el('p', '该成员将立即退出登录，并失去所有项目的访问和管理权限。'),
      el(
        'p',
        '设计文件、交付和评论保留原署名。该成员创建的文件仅可由工作台或项目管理员删除。',
        'muted'
      ),
      actions
    );
    const add = form(
      actions,
      '确认移除',
      async () => {
        await api(`/settings/members/${account.id}`, null, 'DELETE');
        if (body.closest('dialog[open]')) close();
        notice(`已将 ${account.name} 移出工作台`);
        await Promise.all([refresh(), refreshProjects()]);
      },
      '正在移除…'
    );
    const cancel = button('取消', close);
    add(cancel);
    body.querySelector('[type=submit]').className = 'danger-confirm';
    cancel.focus();
  }
  async function loadAccounts() {
    if (!user.admin) return;
    const ticket = ++directoryRequest;
    try {
      const [{ members: users }, catalogue] = await Promise.all([
        api('/settings/members'),
        api('/projects')
      ]);
      if (ticket !== directoryRequest) return;
      const signature = JSON.stringify([users, catalogue]);
      if (signature === accountsSignature) return;
      accountsSignature = signature;
      const opened = new Set(
        [...accounts.querySelectorAll('details[open]')].map((d) => d.dataset.uid)
      );
      accounts.replaceChildren();
      count.textContent = users.length;
      for (const account of users) {
        const card = el('details', null, 'account-card'),
          name = el('summary', null, 'account-name');
        card.dataset.uid = account.id;
        card.dataset.name = account.name.toLocaleLowerCase();
        card.open = opened.has(String(account.id));
        name.append(avatar(account), el('b', account.name));
        if (account.admin) name.append(...roleBadges(true, false));
        const reset = button(
          '重置密码',
          (event) => {
            event.preventDefault();
            resetPassword(account);
          },
          'reset-trigger'
        );
        reset.setAttribute('aria-haspopup', 'dialog');
        name.append(reset);
        name.append(
          el(
            'span',
            account.projects.length ? `${account.projects.length} 个项目` : '未加入项目',
            'project-count'
          )
        );
        const list = el('div', null, 'account-projects');
        card.append(name, list);
        if (!account.projects.length) {
          const row = el('div', null, 'account-project muted');
          row.append(el('span', '暂无项目权限'));
          list.append(row);
        }
        for (const m of account.projects) {
          const row = el('div', null, 'account-project');
          const isLead = catalogue
            .find((p) => p.id === m.id)
            ?.leads.some((person) => person.id === account.id);
          const project = el('div', null, 'account-project-label');
          project.append(
            el('span', projectLabel(m)),
            ...roleBadges(account.admin, isLead || m.role === 'owner')
          );
          row.append(project);
          if (!account.admin) {
            row.append(
              projectRolePicker(
                m.id,
                account.id,
                m.role,
                `${account.name} 在 ${projectLabel(m)} 的权限`,
                refresh
              )
            );
          }
          list.append(row);
        }
        if (!account.admin) {
          const actions = el('div', null, 'account-actions');
          actions.append(button('移出工作台', () => removeAccount(account), 'danger-action'));
          list.append(actions);
        }
        accounts.append(card);
      }
      accounts.append(empty);
      filterAccounts();
    } catch (error) {
      if (ticket !== directoryRequest) return;
      accountsSignature = undefined;
      accounts.replaceChildren(
        el('p', error.message, 'error'),
        button('重新加载账号', loadAccounts)
      );
    }
  }
  if (user.admin) {
    const head = el('header', null, 'settings-section-head');
    const label = el('h2', '工作台账号');
    label.append(count);
    head.append(label, button('邀请注册工作台', inviteToWorkspace));
    directory.append(head, search, accounts);
    columns.append(directory);
    accounts.append(el('p', '正在加载账号…', 'muted'));
    loadAccounts();
  }
  const section = el('section', null, 'settings-section');
  panel.refresh = refresh;
  const projectHead = el('header', null, 'settings-section-head');
  projectHead.append(el('h2', '项目授权'));
  section.append(projectHead);
  columns.append(section);
  if (!projects.length) {
    section.append(el('p', '暂无可管理的项目', 'muted'));
    return panel;
  }
  let current = projects.find((p) => p.id === initialId) ?? projects[0];
  const selector = managedProjectPicker(projects, current, projectLabel, preferences, (project) => {
    current = project;
    return loadMembers();
  });
  const bar = el('div', null, 'settings-tools');
  bar.append(
    selector,
    button(
      '邀请成员',
      () => {
        invite(current.id, projectLabel(current));
        document.querySelector('#dialog').addEventListener('close', refresh, { once: true });
      },
      'primary'
    )
  );
  const roster = el('div');
  if (user.admin) {
    const assign = button('任命项目管理员', async () => {
      const pid = current.id;
      const project = await api(`/projects/${pid}`);
      if (!panel.isConnected || current.id !== pid) return;
      openProjectPeople(
        project,
        async () => {
          await Promise.all([refresh(), refreshProjects()]);
        },
        '任命项目管理员'
      );
    });
    assign.setAttribute('aria-haspopup', 'dialog');
    bar.append(assign);
  }
  section.append(bar, roster);
  let request = 0,
    rosterSignature,
    displayedProject;
  async function loadMembers() {
    const pid = current.id,
      ticket = ++request;
    if (displayedProject !== pid) {
      displayedProject = pid;
      rosterSignature = undefined;
      roster.replaceChildren(el('p', '正在加载项目成员…', 'muted'));
    }
    try {
      const data = await api(`/projects/${pid}/members`);
      if (ticket !== request) return;
      const signature = JSON.stringify(data);
      if (signature === rosterSignature) return;
      rosterSignature = signature;
      roster.replaceChildren(
        memberList(
          pid,
          data,
          async () => {
            await Promise.all([loadMembers(), loadAccounts()]);
          },
          projectLabel(current)
        )
      );
    } catch (error) {
      if (ticket === request) {
        rosterSignature = undefined;
        roster.replaceChildren(
          el('p', error.message, 'error'),
          button('重新加载成员', loadMembers)
        );
      }
    }
  }
  async function refresh() {
    if (panel.isConnected) await Promise.all([projects.length && loadMembers(), loadAccounts()]);
  }
  projectHead.append(button('刷新成员', refresh));
  loadMembers();
  return panel;
}
