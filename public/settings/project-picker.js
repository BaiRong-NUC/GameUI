import { button, el, input } from '../shared/ui.js';

export function managedProjectPicker(projects, current, projectLabel, preferences, onChange) {
  const wrapper = el('div', null, 'field managed-picker');
  const trigger = el('button', projectLabel(current));
  trigger.type = 'button';
  trigger.id = 'managed-project-trigger';
  const label = el('label', '管理项目');
  label.htmlFor = trigger.id;
  const popup = el('div', null, 'managed-project-menu');
  popup.popover = 'auto';
  popup.id = 'managed-project-menu';
  trigger.setAttribute('popovertarget', popup.id);
  const search = input('managedProjectSearch', 'search');
  search.placeholder = '搜索项目名称';
  search.setAttribute('aria-label', search.placeholder);
  const list = el('div', null, 'managed-project-options');
  popup.append(search, list);
  wrapper.append(label, trigger, popup);

  const { pinned, favorites } = preferences;
  const ordered = [...projects].sort(
    (a, b) =>
      pinned.indexOf(b.id) - pinned.indexOf(a.id) ||
      Number(favorites.includes(b.id)) - Number(favorites.includes(a.id)) ||
      projectLabel(a).localeCompare(projectLabel(b), 'zh-CN', { numeric: true })
  );
  function filter() {
    const query = search.value.trim().toLocaleLowerCase();
    list.replaceChildren();
    for (const project of ordered) {
      const name = projectLabel(project);
      if (!name.toLocaleLowerCase().includes(query)) continue;
      const choice = button('', () => {
        popup.hidePopover();
        trigger.focus();
        if (current === project) return;
        current = project;
        trigger.textContent = name;
        return onChange(project);
      });
      choice.setAttribute('aria-pressed', String(project === current));
      choice.append(el('span', name));
      if (pinned.includes(project.id)) choice.append(el('small', '置顶'));
      if (favorites.includes(project.id)) choice.append(el('small', '收藏'));
      list.append(choice);
    }
    if (!list.childElementCount) list.append(el('p', '没有匹配的项目', 'muted'));
  }
  search.oninput = filter;
  popup.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') {
      search.value = '';
      filter();
    }
  });
  popup.addEventListener('toggle', () => {
    if (popup.matches(':popover-open')) search.focus({ preventScroll: true });
  });
  popup.onkeydown = (event) => {
    if (event.isComposing) return;
    const choices = [...list.querySelectorAll('button')];
    if (event.key === 'Enter' && event.target === search) choices[0]?.click();
    else if (choices.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const index = choices.indexOf(event.target);
      choices[
        (event.key === 'ArrowDown' ? index + 1 : Math.max(index, 0) - 1 + choices.length) %
          choices.length
      ].focus();
    }
  };
  return wrapper;
}
