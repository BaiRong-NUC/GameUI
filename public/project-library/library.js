import { button, el, handle, input, select } from '../shared/ui.js';
import { projectPeople } from '../identity/avatars.js';
import { projectManagers } from '../identity/roles.js';
import { reviewProjectRemoval } from './project-removal.js';
import { projectDetails } from './details.js';
import { renameProject } from './new-project.js';

const byName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function positionOpenMenu() {
  const menu = document.querySelector('.project-actions:popover-open');
  if (!menu) return;
  const card = menu.closest('.library-card');
  const bounds = card.getBoundingClientRect();
  const trigger = card.querySelector('.project-more').getBoundingClientRect();
  const gap = 6;
  const maxLeft = document.documentElement.clientWidth - menu.offsetWidth - gap;
  const fitsRight = bounds.right + gap <= maxLeft;
  const left = fitsRight ? bounds.right + gap : trigger.right - menu.offsetWidth;
  const top = fitsRight ? bounds.top : trigger.bottom + gap;
  menu.style.left = `${Math.max(gap, Math.min(left, maxLeft))}px`;
  menu.style.top = `${Math.max(gap, Math.min(top, window.innerHeight - menu.offsetHeight - gap))}px`;
}

window.addEventListener('resize', positionOpenMenu);
window.addEventListener('scroll', positionOpenMenu, { passive: true });

function preferences(userId) {
  const key = `gameui.projects.${userId}`;
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(key));
  } catch {
    /* Storage is optional. */
  }
  const ids = (value) =>
    Array.isArray(value) ? [...new Set(value.filter(Number.isSafeInteger))] : [];
  const data = {
    sort: ['recent', 'favorites'].includes(saved?.sort) ? saved.sort : 'name',
    pinned: ids(saved?.pinned),
    favorites: ids(saved?.favorites),
    recent: ids(saved?.recent)
  };
  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch {
      /* Retain in-memory preferences. */
    }
  }
  return { data, save };
}

function ownerLabel(project) {
  return (
    '管理员 · ' +
    (projectManagers(project)
      .map((person) => person.name)
      .join('、') || '暂未指定')
  );
}

export function projectLibrary(user, refresh, choose, create) {
  const { data, save } = preferences(user.id);
  const nameCounts = new Map();
  function projectLabel(project) {
    return nameCounts.get(project.name) > 1 ? `${project.name} · #${project.id}` : project.name;
  }
  let projects = [],
    lastId;
  const panel = el('section', null, 'project-library'),
    head = el('header', null, 'library-heading');
  head.append(el('h1', '项目库'));
  const controls = el('div', null, 'library-tools'),
    searchBar = el('div', null, 'library-search');
  const search = input('query', 'search');
  search.placeholder = '搜索项目名称';
  search.setAttribute('aria-label', search.placeholder);
  const clear = button('清空搜索', () => {
    search.value = '';
    searchChanged();
    search.focus();
  });
  searchBar.append(search, clear);
  const sort = select(
    [
      ['name', '按名称'],
      ['recent', '最近访问'],
      ['favorites', '我的收藏']
    ],
    data.sort
  );
  sort.setAttribute('aria-label', '项目排序');
  controls.append(searchBar, sort);
  const count = el('span', null, 'library-count muted');
  count.setAttribute('role', 'status');
  const list = el('div', null, 'library-grid');
  head.append(count, controls);
  if (user.admin) head.append(button('新建项目', create, 'primary'));
  const main = el('div', null, 'library-main');
  main.append(head, list);
  const details = projectDetails(enterProject);
  panel.append(main, details.panel);
  let preview;
  function inspect(project) {
    if (project === preview) return;
    details.panel.querySelector(':popover-open')?.hidePopover();
    preview = project;
    for (const card of list.children) {
      const active = card.dataset.id === String(project?.id);
      card.classList.toggle('is-preview', active);
      card.querySelector('.project-choice')?.setAttribute('aria-pressed', String(active));
    }
    details.show(project, project && projectLabel(project));
  }
  function selectProject(project) {
    inspect(project);
    saveSnapshot();
  }
  async function stillVisible(id) {
    await refresh();
    return panel.isConnected && projects.some((p) => p.id === id);
  }
  async function enterProject(id) {
    if (await stillVisible(id)) return choose(id);
  }
  function draw(preferredId = preview?.id) {
    const query = search.value.trim().toLocaleLowerCase();
    clear.hidden = !search.value;
    const pinned = new Map(data.pinned.map((id, index) => [id, index + 1])),
      recent = new Map(data.recent.map((id, i) => [id, i]));
    const matches = projects
      .filter((p) => data.sort !== 'favorites' || data.favorites.includes(p.id))
      .filter((p) => p.name.toLocaleLowerCase().includes(query))
      .sort(
        (a, b) =>
          (pinned.get(b.id) ?? 0) - (pinned.get(a.id) ?? 0) ||
          (data.sort === 'recent'
            ? (recent.get(a.id) ?? recent.size) - (recent.get(b.id) ?? recent.size)
            : 0) ||
          byName.compare(a.name, b.name) ||
          a.id - b.id
      );
    count.textContent = `${matches.length} 个项目`;
    list.replaceChildren();
    if (!matches.length) {
      const empty = el('div', null, 'library-empty');
      empty.append(
        el(
          'h2',
          query ? '没有匹配的项目' : data.sort === 'favorites' ? '暂无收藏项目' : '暂无可访问的项目'
        ),
        el(
          'p',
          query
            ? '试试其他项目名称。'
            : data.sort === 'favorites'
              ? '在项目卡片的更多菜单中选择“收藏”，即可在这里查看。'
              : user.admin
                ? '创建项目后，即可开始整理设计文件。'
                : '请联系项目管理员分配项目，或通过项目邀请链接加入。',
          'muted'
        )
      );
      list.append(empty);
    }
    for (const p of matches) {
      const name = projectLabel(p);
      const card = el('article', null, 'library-card');
      card.dataset.id = p.id;
      const choice = button(name, () => selectProject(p), 'project-choice');
      choice.title = `${name} · 单击查看详情，双击进入项目`;
      choice.ondblclick = handle(() => enterProject(p.id));
      choice.dataset.project = p.id;
      if (lastId === p.id) {
        choice.setAttribute('aria-current', 'true');
        card.classList.add('last-visited');
      }
      const owner = el('p', ownerLabel(p), 'library-owner');
      owner.id = `library-owner-${p.id}`;
      choice.setAttribute('aria-describedby', owner.id);
      const menu = el('div', null, 'project-actions');
      menu.popover = 'auto';
      menu.id = `project-actions-${p.id}`;
      const more = el('button', '•••', 'project-more');
      more.type = 'button';
      more.setAttribute('popovertarget', menu.id);
      more.title = `项目操作 ${name}`;
      more.setAttribute('aria-label', more.title);
      menu.addEventListener('beforetoggle', ({ newState }) => {
        if (newState !== 'open') return;
        menu.style.visibility = 'hidden';
        requestAnimationFrame(() => {
          if (!menu.matches(':popover-open')) return;
          positionOpenMenu();
          menu.style.removeProperty('visibility');
        });
      });
      function preferenceAction(key, label, active) {
        const action = active ? `取消${label}` : label;
        const toggle = button(action, async () => {
          menu.hidePopover();
          if (!(await stillVisible(p.id))) return;
          data[key] = active ? data[key].filter((id) => id !== p.id) : [...data[key], p.id];
          save();
          draw();
          saveSnapshot();
          list.querySelector(`[popovertarget="${menu.id}"]`)?.focus();
        });
        toggle.setAttribute('aria-label', `${action} ${name}`);
        return toggle;
      }
      const favorite = data.favorites.includes(p.id);
      menu.append(
        preferenceAction('favorites', '收藏', favorite),
        preferenceAction('pinned', '置顶', pinned.has(p.id))
      );
      if (p.permissions.includes('rename')) {
        const rename = button('重命名', () => {
          menu.hidePopover();
          renameProject(p, refresh);
        });
        rename.setAttribute('aria-label', `重命名项目 ${name}`);
        menu.append(rename);
      }
      const team = el('div', null, 'library-team');
      team.append(owner, projectPeople(p, user.admin ? refresh : undefined));
      const actionsRow = el('div', null, 'project-card-tools');
      if (favorite) card.classList.add('is-favorite');
      if (pinned.has(p.id)) {
        const mark = el('span', null, 'project-pin-tab');
        mark.title = '已置顶';
        mark.setAttribute('role', 'img');
        mark.setAttribute('aria-label', mark.title);
        actionsRow.append(mark);
      }
      actionsRow.append(more);
      const inspectButton = button(
        '详情',
        () => {
          selectProject(p);
          details.panel.scrollIntoView({ block: 'start' });
        },
        'inspect-project'
      );
      actionsRow.prepend(inspectButton);
      card.append(choice, team, actionsRow, menu);
      const status = [favorite && '已收藏', pinned.has(p.id) && '已置顶'].filter(Boolean);
      if (status.length) card.setAttribute('aria-label', [name, ...status].join('，'));
      if (user.admin) {
        const remove = button(
          '删除',
          () => {
            menu.hidePopover();
            return reviewProjectRemoval(p, refresh);
          },
          'project-remove'
        );
        remove.setAttribute('aria-label', `删除项目 ${name}`);
        menu.append(remove);
      }
      list.append(card);
    }
    const next =
      matches.find((p) => p.id === preferredId) ??
      matches.find((p) => p.id === lastId) ??
      matches[0];
    details.panel.querySelector(':popover-open')?.hidePopover();
    preview = null;
    inspect(next);
  }
  function snapshot(enteringId) {
    return {
      userId: user.id,
      query: search.value,
      scroll: window.scrollY,
      focus: enteringId ?? lastId,
      selected: enteringId ?? preview?.id
    };
  }
  function saveSnapshot() {
    window.history.replaceState({ ...window.history.state, library: snapshot() }, '');
  }
  function searchChanged() {
    draw();
    saveSnapshot();
  }
  search.oninput = searchChanged;
  sort.onchange = () => {
    data.sort = sort.value;
    save();
    draw();
    saveSnapshot();
  };
  panel.onkeydown = handle((event) => {
    if (event.isComposing || (event.target !== search && !event.target.matches('.project-choice')))
      return;
    const choices = [...list.querySelectorAll('.project-choice')];
    if (!choices.length) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat)
        return enterProject(
          Number((event.target === search ? choices[0] : event.target).dataset.project)
        );
    }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const index = choices.indexOf(event.target);
      choices[
        ((event.key === 'ArrowDown' ? index + 1 : Math.max(index, 0) - 1) + choices.length) %
          choices.length
      ].focus();
    }
  });
  return {
    panel,
    refreshStats() {
      details.invalidate();
      if (preview && panel.isConnected) details.show(preview, projectLabel(preview));
    },
    projectLabel,
    preferences: data,
    snapshot,
    restore(snapshot) {
      details.invalidate();
      const saved = snapshot?.userId === user.id ? snapshot : null;
      if (saved) {
        search.value = saved.query;
        lastId = saved.focus;
      }
      const preferredId = saved?.selected ?? lastId;
      draw(preferredId);
      if (preferredId)
        list.querySelector('.is-preview .project-choice')?.focus({ preventScroll: true });
      window.scrollTo(0, saved?.scroll ?? 0);
    },
    visit(id) {
      lastId = id;
      if (data.recent[0] !== id) {
        data.recent = [id, ...data.recent.filter((v) => v !== id)];
        save();
      }
      draw();
    },
    update(list) {
      if (projects === list) return;
      details.invalidate();
      projects = list;
      nameCounts.clear();
      for (const p of list) nameCounts.set(p.name, (nameCounts.get(p.name) || 0) + 1);
      const allowed = new Set(list.map((p) => p.id));
      for (const field of ['recent', 'pinned', 'favorites'])
        data[field] = data[field].filter((id) => allowed.has(id));
      save();
      draw();
    }
  };
}
