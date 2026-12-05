import { api, button, el, field, handle, select } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';
import { invite } from './invite.js';
import { inviteToWorkspace } from './workspace-invites.js';
import { memberList } from './roster.js';

export function memberSettings(user, projects, initialId, visible) {
  const nameCounts = new Map();
  for (const p of visible) nameCounts.set(p.name, (nameCounts.get(p.name) || 0) + 1);
  const projectLabel = (p) => (nameCounts.get(p.name) > 1 ? `${p.name} · #${p.id}` : p.name);
  const panel = el('section', null, 'member-settings');
  const heading = el('header', null, 'settings-heading');
  const title = el('div');
  title.append(el('p', '设置', 'eyebrow'), el('h1', '成员管理'));
  heading.append(title);
  if (user.admin) heading.append(button('邀请注册工作台', inviteToWorkspace, 'primary'));
  panel.append(heading);
  const directory = el('section', null, 'settings-section');
  const accounts = el('div', null, 'account-list');
  async function loadAccounts() {
    if (!user.admin) return;
    try {
      const [{ members: users }, catalogue] = await Promise.all([
        api('/settings/members'),
        api('/projects')
      ]);
      accounts.replaceChildren();
      const labels = el('div', null, 'directory-labels');
      labels.append(el('span', '账号'), el('span', '所属项目'), el('span', '项目角色'));
      accounts.append(labels);
      for (const account of users) {
        const card = el('article', null, 'account-card'),
          name = el('div', null, 'account-name');
        name.append(el('b', account.name));
        if (account.admin) name.append(el('small', '工作台管理员'));
        const list = el('div', null, 'account-projects');
        card.append(name, list);
        if (!account.projects.length) {
          const row = el('div', null, 'account-project muted');
          row.append(el('span', '未加入项目'), el('span', '—'));
          list.append(row);
        }
        for (const m of account.projects) {
          const row = el('div', null, 'account-project');
          const lead = catalogue.find((p) => p.id === m.id)?.lead;
          row.append(
            el('span', projectLabel(m)),
            el('span', (lead?.id === account.id ? '负责' : '参与') + ' · ' + roleName[m.role])
          );
          list.append(row);
        }
        accounts.append(card);
      }
    } catch (error) {
      accounts.replaceChildren(
        el('p', error.message, 'error'),
        button('重新加载账号', loadAccounts)
      );
    }
  }
  if (user.admin) {
    directory.append(el('h2', '工作台账号'), accounts);
    panel.append(directory);
    accounts.append(el('p', '正在加载账号…', 'muted'));
    loadAccounts();
  }
  const section = el('section', null, 'settings-section');
  section.append(el('h2', '项目授权'));
  panel.append(section);
  if (!projects.length) {
    section.append(el('p', '暂无可管理的项目', 'muted'));
    return panel;
  }
  const selector = select(
    projects.map((p) => [p.id, projectLabel(p)]),
    projects.some((p) => p.id === initialId) ? initialId : projects[0].id
  );
  const bar = el('div', null, 'settings-tools');
  bar.append(
    field('管理项目', selector),
    button('邀请成员', () => {
      invite(Number(selector.value), selector.selectedOptions[0].textContent);
      document.querySelector('#dialog').addEventListener('close', refresh, { once: true });
    })
  );
  const roster = el('div');
  section.append(bar, roster);
  let request = 0;
  async function loadMembers() {
    const pid = Number(selector.value),
      ticket = ++request;
    roster.replaceChildren(el('p', '正在加载项目成员…', 'muted'));
    try {
      const data = await api(`/projects/${pid}/members`);
      if (ticket !== request) return;
      roster.replaceChildren(
        memberList(pid, data, async () => {
          await Promise.all([loadMembers(), loadAccounts()]);
        })
      );
    } catch (error) {
      if (ticket === request)
        roster.replaceChildren(
          el('p', error.message, 'error'),
          button('重新加载成员', loadMembers)
        );
    }
  }
  async function refresh() {
    if (panel.isConnected) await Promise.all([loadMembers(), loadAccounts()]);
  }
  bar.append(button('刷新成员', refresh));
  selector.onchange = handle(loadMembers);
  loadMembers();
  return panel;
}
