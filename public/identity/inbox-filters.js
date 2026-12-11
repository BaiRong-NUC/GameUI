import { el, handle, input, select } from '../shared/ui.js';

export function inboxFilters(onChange) {
  const controls = el('div', null, 'inbox-filters');
  const search = input('inbox-search', 'search');
  search.setAttribute('aria-label', '搜索信箱');
  const project = select([]);
  project.setAttribute('aria-label', '按项目筛选');
  const sender = select([]);
  sender.setAttribute('aria-label', '按发送人筛选');
  controls.append(search, project, sender);
  search.oninput = project.onchange = sender.onchange = handle(onChange);

  function options(control, label, entries, id, name) {
    const previous = control.value;
    const choices = new Map(entries.map((item) => [String(item[id]), item[name]]));
    if (previous && !choices.has(previous)) choices.set(previous, control.selectedOptions[0].text);
    control.replaceChildren(new Option(label, ''));
    for (const [value, text] of [...choices].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN')))
      control.add(new Option(text, value));
    if (choices.has(previous)) control.value = previous;
  }

  function update(category, entries) {
    const requests = category === 'requests';
    search.placeholder = requests ? '搜索原名或申请的新名' : '搜索成员、项目、画板或通知内容';
    project.hidden = sender.hidden = requests;
    if (!requests) {
      options(project, '全部项目', entries, 'pid', 'project');
      options(sender, '全部发送人', entries, 'senderId', 'sender');
    }
  }

  function filter(entries) {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter((item) => {
      if (!project.hidden && project.value && project.value !== String(item.pid)) return false;
      if (!sender.hidden && sender.value && sender.value !== String(item.senderId)) return false;
      if (!terms.length) return true;
      const text = [
        item.original,
        item.requested,
        item.sender,
        item.project,
        item.title,
        item.boardName,
        item.note
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return terms.every((term) => text.includes(term));
    });
  }

  function reset() {
    search.value = project.value = sender.value = '';
  }
  return { controls, update, filter, reset };
}
