import { api, button, el, input } from '../shared/ui.js';
import { avatar } from '../identity/avatars.js';
import { projectManagers } from '../identity/roles.js';
import { formatBytes } from '../releases/storage-usage.js';

function personLabel(person) {
  const entry = el('span', null, 'detail-person');
  entry.title = person.name;
  entry.append(avatar(person), el('span', person.name));
  return entry;
}

function roleRow(role, people) {
  const row = el('div', null, 'detail-role');
  row.append(el('span', role, 'muted'));
  for (const person of people.slice(0, 2)) row.append(personLabel(person));
  if (!people.length) row.append(el('span', '暂无', 'muted'));
  if (people.length <= 2) return row;

  const pop = el('div', null, 'role-popover');
  pop.popover = 'auto';
  pop.id = `library-role-${role}`;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', `${role}成员`);
  const more = el('button', '•••', 'role-more');
  more.type = 'button';
  more.setAttribute('popovertarget', pop.id);
  more.setAttribute('aria-label', `查看全部 ${people.length} 位${role}成员`);
  const header = el('div', null, 'roster-heading');
  const close = button('×', () => pop.hidePopover());
  close.setAttribute('aria-label', '关闭名单');
  header.append(el('h3', `${role}成员`), el('small', `${people.length} 人`, 'muted'), close);
  const search = input('roleSearch', 'search');
  search.placeholder = '搜索成员姓名';
  search.setAttribute('aria-label', search.placeholder);
  const list = el('div', null, 'role-roster');
  function filter() {
    const query = search.value.trim().toLocaleLowerCase();
    list.replaceChildren(
      ...people.filter((p) => p.name.toLocaleLowerCase().includes(query)).map(personLabel)
    );
    if (!list.childElementCount) list.append(el('p', '没有匹配的成员', 'muted'));
    list.scrollTop = 0;
  }
  search.oninput = filter;
  pop.append(header, search, list);
  function position() {
    const rect = row.getBoundingClientRect();
    const left = rect.left - pop.offsetWidth - 16;
    const top = left >= 8 ? rect.top - 16 : rect.bottom + 4;
    pop.style.left = `${Math.max(8, left >= 8 ? left : Math.min(rect.left, innerWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = `${Math.max(8, Math.min(top, innerHeight - pop.offsetHeight - 8))}px`;
  }
  let events;
  pop.addEventListener('toggle', () => {
    events?.abort();
    if (!pop.matches(':popover-open')) return;
    search.value = '';
    filter();
    position();
    search.focus({ preventScroll: true });
    events = new AbortController();
    for (const type of ['scroll', 'resize'])
      window.addEventListener(type, position, { signal: events.signal, passive: true });
  });
  row.append(more, pop);
  return row;
}

export function projectDetails(enterProject) {
  const panel = el('aside', null, 'library-details');
  panel.setAttribute('aria-label', '项目详情');
  const cache = new Map();
  let rendered;
  const title = el('h3', null, 'details-project');
  const heading = el('div', null, 'details-heading');
  heading.append(
    title,
    button('进入项目', () => enterProject(rendered.id), 'details-enter')
  );
  const roles = el('section', null, 'detail-roles');
  const stats = el('section', null, 'detail-stats');
  const grid = el('dl');
  const fields = [
    ['psds', 'PSD / PSB 文件'],
    ['bytes', '存储占用'],
    ['branches', '版本分支', '项目内的草稿和已确认交付的版本总数，排除画板已全部删除的版本'],
    ['releases', '交付版本', '已确认交付的版本，排除画板已全部删除的版本']
  ];
  const values = fields.map(([, name, description]) => {
    const cell = el('div');
    if (description) cell.title = description;
    const value = el('dd');
    cell.append(el('dt', name), value);
    grid.append(cell);
    return value;
  });
  stats.append(el('h3', '项目统计'), grid);
  panel.append(el('h2', '项目详情'), heading, roles, stats);

  function show(project, label) {
    panel.hidden = !project;
    if (!project) {
      rendered = null;
      return;
    }
    if (rendered !== project || title.textContent !== label) {
      title.textContent = label;
      roles.replaceChildren(el('h3', '成员分工'), roleRow('管理员', projectManagers(project)));
      for (const [key, role] of [
        ['designer', '美术'],
        ['developer', '研发'],
        ['viewer', '游客']
      ]) {
        roles.append(
          roleRow(
            role,
            project.members.filter((p) => p.role === key)
          )
        );
      }
      rendered = project;
    }
    if (!panel.isConnected) return;
    const id = project.id;
    let entry = cache.get(id);
    if (!entry) {
      entry = { data: null };
      cache.set(id, entry);
      api(`/projects/${id}/stats`).then(
        (data) => {
          entry.data = data;
          if (rendered?.id === id && cache.get(id) === entry) displayStats(data);
        },
        () => {
          if (cache.get(id) !== entry) return;
          cache.delete(id);
          if (rendered?.id === id) displayStats(null, '暂不可用');
        }
      );
    }
    displayStats(entry.data);
  }
  function displayStats(data, fallback = '…') {
    stats.setAttribute('aria-busy', String(!data && fallback === '…'));
    fields.forEach(([key], i) => {
      values[i].textContent = data
        ? key === 'bytes'
          ? formatBytes(data[key])
          : data[key]
        : fallback;
    });
  }
  return { panel, show, invalidate: () => cache.clear() };
}
