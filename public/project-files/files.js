import { api, button, close, el, field, form, input, modal, select } from '../shared/ui.js';

export function projectFiles(project, openFile, addFile, reload) {
  const base = `/projects/${project.id}`;
  const canEdit = project.permissions.includes('upload');
  const pane = el('section', null, 'file-pane');
  const heading = el('div', null, 'file-pane-heading');
  const title = el('h2', '设计文件');
  heading.append(title);
  const search = input('files', 'search');
  search.placeholder = '搜索当前项目文件或分组';
  search.setAttribute('aria-label', search.placeholder);
  const sort = select([
    ['name', '按名称'],
    ['updated', '按更新时间']
  ]);
  sort.setAttribute('aria-label', '文件排序');
  const tools = el('div', null, 'file-tools');
  tools.append(sort);
  const list = el('nav', null, 'file-list');
  list.setAttribute('aria-label', '设计文件列表');
  const trigger = button('', openDrawer, 'file-drawer-trigger');
  trigger.setAttribute('aria-haspopup', 'dialog');
  const drawer = el('dialog', null, 'file-drawer');
  drawer.setAttribute('aria-label', '设计文件');
  const dismiss = button('关闭', () => drawer.close(), 'drawer-close');
  heading.append(dismiss);
  const footer = el('div', null, 'file-footer');
  if (canEdit) {
    tools.append(button('新建分组', () => editGroup(null)));
    footer.append(button('＋ 新增设计文件', addFile, 'rail-action'));
  }
  pane.append(heading, search, tools, list, footer);
  const collapsed = new Set();
  let groups = [],
    files = [],
    sourceDocs,
    current,
    ticket = 0,
    destroyed = false;
  let host;
  function openDrawer() {
    drawer.append(pane);
    document.body.append(drawer);
    drawer.showModal();
    search.focus();
  }
  drawer.addEventListener('close', () => {
    if (drawer.open) return;
    drawer.remove();
    host?.append(pane);
    trigger.focus();
  });
  const narrow = matchMedia('(max-width:600px)');
  const resize = () => {
    if (!narrow.matches && drawer.open) drawer.close();
  };
  narrow.addEventListener('change', resize);
  async function fetchFiles() {
    const revision = ++ticket;
    list.setAttribute('aria-busy', 'true');
    try {
      const params = new URLSearchParams({ sort: sort.value, q: search.value.trim() });
      const result = await api(`${base}/documents?${params}`);
      if (destroyed || revision !== ticket) return;
      files = result;
      draw();
    } catch (error) {
      if (!destroyed && revision === ticket)
        list.replaceChildren(el('p', error.message), button('重试文件列表', fetchFiles));
    } finally {
      if (revision === ticket) list.removeAttribute('aria-busy');
    }
  }
  search.oninput = fetchFiles;
  sort.onchange = fetchFiles;
  function change(title, submit, controls, save) {
    const body = modal(title);
    form(body, submit, async (values) => {
      await save(values);
      close();
      await reload();
    })(...controls);
  }
  function editGroup(group) {
    const name = input('name', 'text', group?.name);
    name.required = true;
    name.maxLength = 120;
    change(group ? '重命名分组' : '新建分组', '保存分组', [field('分组名称', name)], (values) =>
      api(
        base + '/groups' + (group ? '/' + group.id : ''),
        { name: values.get('name') },
        group ? 'PATCH' : 'POST'
      )
    );
  }
  function groupMenu(group) {
    const body = modal('管理分组');
    body.append(
      el('p', group.name),
      button('重命名分组', () => editGroup(group))
    );
    if (group.canDelete)
      body.append(
        button(
          '删除分组',
          () => {
            change(
              '删除分组',
              '确认删除分组',
              [el('p', `删除「${group.name}」后，其中的文件将移至未分组。`)],
              () => api(`${base}/groups/${group.id}`, null, 'DELETE')
            );
          },
          'danger-action'
        )
      );
  }
  function move(doc) {
    const target = select(
      [['', '未分组'], ...groups.map((g) => [g.id, g.name])],
      doc.groupId ?? ''
    );
    target.name = 'group';
    change('移动文件', '保存位置', [el('p', doc.name), field('目标分组', target)], () =>
      api(
        `${base}/documents/${doc.id}/group`,
        { groupId: target.value ? Number(target.value) : null },
        'PATCH'
      )
    );
  }
  async function removeFile(doc) {
    const route = `/documents/${doc.id}`;
    const review = await api(route + '/removal');
    if (destroyed) return;
    change(
      '删除设计文件',
      '确认删除文件',
      [
        el('strong', `${review.name} · #${doc.id}`),
        el(
          'p',
          `将永久删除此文件、${review.versions} 个交付版本和 ${review.comments} 条标注。`,
          'muted'
        )
      ],
      () => api(route, { token: review.token }, 'DELETE')
    );
    document.querySelector('#dialog button[type=submit]').className = 'danger-confirm';
  }
  function draw() {
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    const filtering = Boolean(query);
    const sections = [...groups, { id: null, name: '未分组' }];
    const matchesGroup = (group) => group.name.toLowerCase().includes(query);
    const nameCounts = new Map();
    for (const file of files) nameCounts.set(file.name, (nameCounts.get(file.name) || 0) + 1);
    if (filtering && !files.length && !sections.some(matchesGroup)) {
      list.append(
        el('p', '没有匹配的文件或分组'),
        button('清空搜索', () => {
          search.value = '';
          search.focus();
          return fetchFiles();
        })
      );
      return;
    }
    for (const group of sections) {
      const items = files.filter((d) => d.groupId === group.id);
      if (filtering && !items.length && !matchesGroup(group)) continue;
      const block = el('section', null, 'file-group'),
        bar = el('div', null, 'file-group-head');
      const expanded = filtering || !collapsed.has(group.id);
      const toggle = button(
        '',
        () => {
          if (filtering) return;
          if (expanded) collapsed.add(group.id);
          else collapsed.delete(group.id);
          draw();
          list.querySelector(`[data-group="${group.id}"]`).focus();
        },
        'file-group-toggle'
      );
      toggle.dataset.group = group.id;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-label', group.name + '，' + items.length + ' 个文件');
      toggle.append(
        el('span', expanded ? '▾' : '▸'),
        el('b', group.name),
        el('small', String(items.length))
      );
      bar.append(toggle);
      block.append(bar);
      if (canEdit && group.id !== null) {
        const manage = button('···', () => groupMenu(group), 'file-more');
        manage.setAttribute('aria-label', '管理分组 ' + group.name);
        bar.append(manage);
      }
      if (expanded) {
        for (const d of items) {
          const row = el('div', null, 'file-line' + (d.id === current ? ' current' : ''));
          const choice = button(
            d.name,
            async () => {
              const ok = await openFile(d.id);
              if (ok && drawer.open) drawer.close();
            },
            'doc-link'
          );
          choice.title = d.name;
          if (nameCounts.get(d.name) > 1) choice.append(el('small', ` #${d.id}`, 'file-id'));
          if (d.id === current) choice.setAttribute('aria-current', 'page');
          row.append(choice);
          if (canEdit) {
            const edit = button('↗', () => move(d), 'file-more');
            edit.setAttribute('aria-label', '移动文件 ' + d.name);
            edit.title = edit.getAttribute('aria-label');
            row.append(edit);
          }
          if (d.canDelete) {
            const remove = button('删除', () => removeFile(d), 'file-more file-remove');
            remove.title = `删除文件 ${d.name} #${d.id}`;
            remove.setAttribute('aria-label', remove.title);
            row.append(remove);
          }
          block.append(row);
        }
        if (!items.length) block.append(el('p', '暂无文件', 'group-empty'));
      }
      list.append(block);
    }
  }
  return {
    trigger,
    mount(container, docs, groupList, doc) {
      host = container;
      if (!drawer.open) host.append(pane);
      current = doc?.id;
      trigger.textContent = '设计文件 · ' + (doc?.name ?? '暂无文件');
      trigger.title = trigger.textContent;
      groups = groupList;
      if (!docs) {
        list.replaceChildren(el('p', '正在加载设计文件…'));
        return;
      }
      if (sourceDocs !== docs) {
        sourceDocs = docs;
        fetchFiles();
      } else draw();
    },
    destroy() {
      destroyed = true;
      ticket++;
      narrow.removeEventListener('change', resize);
      host = null;
      if (drawer.open) drawer.close();
      drawer.remove();
    }
  };
}
