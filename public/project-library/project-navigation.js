import { el, button, input, select } from '../shared/ui.js';

const byName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function preferences(userId) {
  const key = `gameui.projects.${userId}`;
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(key));
  } catch {
    // Storage may be unavailable in a private or restricted browsing session.
  }
  const ids = (value) =>
    Array.isArray(value) ? [...new Set(value.filter(Number.isSafeInteger))] : [];
  const data = {
    sort: saved?.sort === 'recent' ? 'recent' : 'name',
    pinned: ids(saved?.pinned),
    recent: ids(saved?.recent)
  };
  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch {
      // Keep working with in-memory preferences.
    }
  }
  return { data, save };
}

export function projectNavigation(userId, refresh, choose) {
  const { data, save } = preferences(userId);
  let projects = [],
    current,
    ready = false;
  const nameCounts = new Map();
  const trigger = button('', open, 'project-picker');
  trigger.setAttribute('aria-label', '当前项目');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  const caption = el('span');
  caption.id = 'current-project-name';
  trigger.setAttribute('aria-describedby', caption.id);
  trigger.append(caption);
  const dialog = el('dialog', null, 'project-dialog');
  dialog.setAttribute('aria-labelledby', 'project-heading');
  const head = el('div', null, 'dialog-head'),
    title = el('h2', '切换项目');
  title.id = 'project-heading';
  const close = button('×', () => dialog.close());
  close.setAttribute('aria-label', '关闭项目选择');
  head.append(title, close);
  const searchBar = el('div', null, 'project-search'),
    search = input('query');
  search.placeholder = '搜索项目名称';
  search.setAttribute('aria-label', search.placeholder);
  search.autocomplete = 'off';
  const clear = button('清空', () => {
    search.value = '';
    draw();
    search.focus();
  });
  searchBar.append(search, clear);
  const controls = el('div', null, 'project-controls'),
    count = el('span', null, 'muted');
  count.setAttribute('role', 'status');
  const sort = select(
    [
      ['name', '按名称'],
      ['recent', '最近访问']
    ],
    data.sort
  );
  sort.setAttribute('aria-label', '项目排序');
  controls.append(count, sort);
  const list = el('div', null, 'project-results');
  dialog.append(head, searchBar, controls, list);

  function label(project) {
    return nameCounts.get(project.name) > 1 ? `${project.name} · #${project.id}` : project.name;
  }
  async function stillAccessible(id) {
    await refresh();
    return dialog.open && projects.some((project) => project.id === id);
  }
  function draw() {
    list.replaceChildren();
    clear.hidden = !search.value;
    if (!ready) return;
    const query = search.value.trim().toLocaleLowerCase();
    const pinned = new Set(data.pinned),
      recency = new Map(data.recent.map((id, i) => [id, i]));
    const matches = projects
      .filter((p) => p.name.toLocaleLowerCase().includes(query))
      .sort((a, b) => {
        const recent =
          data.sort === 'recent'
            ? (recency.get(a.id) ?? recency.size) - (recency.get(b.id) ?? recency.size)
            : 0;
        return (
          Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
          recent ||
          byName.compare(a.name, b.name) ||
          a.id - b.id
        );
      });
    count.textContent = `${matches.length} 个项目`;
    if (!matches.length)
      list.append(el('p', query ? '没有匹配的项目' : '暂无可访问的项目', 'project-empty'));
    for (const p of matches) {
      const name = label(p),
        selected = p.id === current,
        isPinned = pinned.has(p.id);
      const line = el('div', null, 'project-row');
      const selectProject = button(
        name,
        async () => {
          if (!(await stillAccessible(p.id))) return;
          dialog.close();
          return choose(p.id);
        },
        'project-choice'
      );
      if (selected) selectProject.setAttribute('aria-current', 'true');
      const pin = button(
        isPinned ? '★' : '☆',
        async () => {
          if (!(await stillAccessible(p.id))) return;
          data.pinned = isPinned ? data.pinned.filter((id) => id !== p.id) : [...data.pinned, p.id];
          save();
          draw();
          list.querySelector(`[data-pin="${p.id}"]`).focus();
        },
        'project-pin'
      );
      pin.dataset.pin = p.id;
      pin.title = `${isPinned ? '取消置顶' : '置顶'} ${name}`;
      pin.setAttribute('aria-label', pin.title);
      pin.setAttribute('aria-pressed', String(isPinned));
      line.append(selectProject, pin);
      list.append(line);
    }
  }
  async function open() {
    search.value = '';
    ready = false;
    draw();
    count.textContent = '正在获取项目…';
    const rect = trigger.getBoundingClientRect();
    dialog.style.setProperty('--picker-left', `${Math.max(12, rect.left)}px`);
    dialog.style.setProperty(
      '--picker-top',
      `${Math.max(12, Math.min(rect.bottom + 6, innerHeight / 3))}px`
    );
    document.body.append(dialog);
    dialog.showModal();
    trigger.setAttribute('aria-expanded', 'true');
    search.focus();
    try {
      await refresh();
      ready = true;
      draw();
    } catch (error) {
      count.textContent = error.message;
    }
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    dialog.remove();
    trigger.setAttribute('aria-expanded', 'false');
    trigger.focus();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      dialog.close();
  });
  search.oninput = draw;
  sort.onchange = () => {
    data.sort = sort.value;
    save();
    draw();
  };
  dialog.onkeydown = (event) => {
    if (event.isComposing || (event.target !== search && !event.target.matches('.project-choice')))
      return;
    const choices = [...list.querySelectorAll('.project-choice')];
    if (!choices.length) return;
    if (event.key === 'Enter' && event.target === search) {
      event.preventDefault();
      choices[0].click();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = choices.indexOf(event.target);
      const next = event.key === 'ArrowDown' ? index + 1 : (index < 0 ? 0 : index) - 1;
      choices[(next + choices.length) % choices.length].focus();
    }
  };
  return {
    trigger,
    destroy: () => dialog.remove(),
    visit(id) {
      if (id != null && data.recent[0] !== id) {
        data.recent = [id, ...data.recent.filter((p) => p !== id)];
        save();
      }
    },
    update(accessible, id) {
      projects = accessible;
      current = id;
      nameCounts.clear();
      for (const { name } of projects) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
      const allowed = new Set(projects.map((p) => p.id));
      for (const field of ['pinned', 'recent']) {
        const valid = data[field].filter((item) => allowed.has(item));
        if (valid.length !== data[field].length) {
          data[field] = valid;
          save();
        }
      }
      const project = projects.find((p) => p.id === current);
      caption.textContent = project ? label(project) : '选择项目';
      trigger.title = caption.textContent;
      if (dialog.open && ready) draw();
    }
  };
}
