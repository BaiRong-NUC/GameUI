import { api, button, close, el, form, input, modal, notice } from '../shared/ui.js';
import { roleName } from './roles.js';

export function avatar(person) {
  const mark = el('span', Array.from(person.name.trim())[0]?.toLocaleUpperCase(), 'person-avatar');
  mark.dataset.tone = person.id % 6;
  mark.setAttribute('aria-hidden', 'true');
  mark.title = person.name;
  return mark;
}

function sortedPeople(project) {
  const leads = new Set(project.leads.map((person) => person.id));
  const priority = (person) =>
    person.admin ? 0 : person.role === 'owner' ? 1 : leads.has(person.id) ? 2 : 3;
  return [...project.members].sort(
    (a, b) => priority(a) - priority(b) || a.name.localeCompare(b.name, 'zh-CN') || a.id - b.id
  );
}

export function roleBadges(isAdmin, isLead) {
  const badges = [];
  if (isAdmin) badges.push(el('small', '管理员', 'admin-badge'));
  if (isLead) badges.push(el('small', '负责人', 'lead-badge'));
  return badges;
}

export function openProjectPeople(project, onLeadChanged, title = '项目成员') {
  const people = sortedPeople(project);
  const leads = new Set(project.leads.map((person) => person.id));
  const list = modal(title);
  const search = input('memberSearch', 'search');
  search.placeholder = '搜索成员姓名';
  search.setAttribute('aria-label', search.placeholder);
  search.className = 'people-search';
  const roster = el('div', null, 'people-list');
  const empty = el('p', '没有匹配的成员', 'people-empty');
  empty.setAttribute('role', 'status');
  const entries = people.map((person) => {
    const entry = el(onLeadChanged ? 'label' : 'div', null, 'person-line');
    const roles = el('span', null, 'person-roles');
    roles.append(...roleBadges(person.admin || person.role === 'owner', leads.has(person.id)));
    if (!roles.childElementCount) roles.append(el('small', roleName[person.role]));
    entry.append(avatar(person), el('strong', person.name), roles);
    if (onLeadChanged) {
      const check = input('lead', 'checkbox', String(person.id));
      check.checked = leads.has(person.id);
      check.setAttribute('aria-label', `设 ${person.name} 为项目负责人`);
      entry.append(check);
    }
    return entry;
  });
  if (!people.length) {
    list.append(el('p', '本项目暂无成员', 'muted'));
    return;
  }
  roster.append(...entries, empty);
  empty.hidden = true;
  search.oninput = () => {
    const query = search.value.trim().toLocaleLowerCase();
    let visible = 0;
    entries.forEach((entry, i) => {
      entry.hidden = !people[i].name.toLocaleLowerCase().includes(query);
      if (!entry.hidden) visible++;
    });
    empty.hidden = visible > 0;
    roster.scrollTop = 0;
  };
  list.append(search);
  if (onLeadChanged) {
    form(list, '保存负责人', async (values) => {
      const uids = values.getAll('lead').map(Number);
      await api(`/projects/${project.id}/lead`, { uids, previous: [...leads] }, 'PATCH');
      close();
      await onLeadChanged();
      notice('项目负责人已更新');
    })(el('p', '可勾选多位负责人。全部取消后由工作台管理员接任。', 'muted'), roster);
  } else list.append(roster);
  search.focus();
}

export function projectPeople(project, onLeadChanged) {
  const people = sortedPeople(project);
  const trigger = button('', () => openProjectPeople(project, onLeadChanged), 'people-trigger');
  trigger.setAttribute('aria-label', `查看项目成员，共 ${people.length} 人`);
  trigger.setAttribute('aria-haspopup', 'dialog');
  for (const person of people.slice(0, 4)) trigger.append(avatar(person));
  if (people.length > 4) {
    const more = el('span', '…', 'person-avatar people-more');
    more.setAttribute('aria-hidden', 'true');
    trigger.append(more);
  }
  trigger.append(el('span', `${people.length} 人`, 'people-count'));
  return trigger;
}
