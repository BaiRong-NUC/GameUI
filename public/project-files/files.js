import { signature } from '../identity/signature.js';
import { actionMenu } from '../shared/action-menu.js';
import { sortBoardRows } from '../shared/board-order.js';
import { boardActions } from './board-actions.js';
import { boardSorting } from './board-sort.js';
import { folderScope } from './folder-scope.js';
import { actionDialog, dialogForm } from '../shared/action-dialog.js';
import { api, button, close, el, field, form, input, modal, notice, select } from '../shared/ui.js';

function lineIcon(symbol, className) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.classList.add(className);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', symbol);
  svg.append(path);
  return svg;
}

export function projectFiles(project, openFile, reload, selectGroup, selectBoard, getHistory) {
  const base = `/projects/${project.id}`;
  const canEdit = project.permissions.includes('upload');
  const pane = el('section', null, 'file-pane canvas-files');
  const heading = el('div', null, 'file-pane-heading');
  const title = el('h2', '设计文件');
  heading.append(title);
  let query = '',
    sortBy = 'manual',
    creator = '';
  const tools = el('div', null, 'file-tools');
  tools.setAttribute('role', 'group');
  tools.setAttribute('aria-label', '文件工具');
  function tool(label, symbol, open) {
    const control = button('', open, 'file-tool');
    control.title = label;
    control.setAttribute('aria-label', label);
    control.setAttribute('aria-haspopup', 'dialog');
    control.append(lineIcon(symbol));
    tools.append(control);
    return control;
  }
  const searchTool = tool(
    '搜索文件或分组',
    'M15.7 15.7 21 21 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
    openSearch
  );
  const filterTool = tool(
    '排序与筛选',
    'M3 6h11m4 0h3M3 12h3m4 0h11M3 18h9m4 0h5M14 4v4M7 10v4m6 2v4',
    openFilters
  );
  const compareTool = button(
    '多选',
    () => {
      const single = new URLSearchParams(location.search).get('group');
      selectGroup(
        single === 'none' ? null : Number(single),
        history.state?.compareFolders ? null : folderScope()
      );
    },
    'folder-compare'
  );
  tools.prepend(compareTool);
  const active = el('div', null, 'file-filters');
  const list = el('nav', null, 'file-list');
  list.setAttribute('aria-label', '设计文件列表');
  const trigger = button('设计文件', openDrawer, 'file-drawer-trigger');
  trigger.setAttribute('aria-haspopup', 'dialog');
  const drawer = el('dialog', null, 'file-drawer');
  drawer.setAttribute('aria-label', '设计文件');
  const dismiss = button('关闭', () => drawer.close(), 'drawer-close');
  heading.append(tools, dismiss);
  if (canEdit) {
    tool(
      '新建分组',
      'M3 8V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Zm9 2v7m-3.5-3.5h7',
      (event) => createGroup(event.currentTarget)
    );
  }
  pane.append(heading, active, list);
  const openFolders = new Set();
  let lastScope;
  let groups = [],
    files = [],
    sourceDocs,
    ticket = 0,
    destroyed = false;
  let host, composerEvents;
  let selectedBoards = new Set();
  let rangeAnchor, anchorGroup;
  const actions = boardActions({
    project,
    drawer,
    reload,
    getHistory,
    getDocs: () => sourceDocs || [],
    getGroups: () => groups,
    getSelection: () => selectedBoards
  });
  const sorting = boardSorting(list, async (move) => {
    const { ids } = await api(base + '/board-order', move, 'PUT');
    if (destroyed) return;
    const positions = new Map(ids.map((id, index) => [id, index]));
    for (const doc of sourceDocs) {
      for (const board of doc.boards) {
        if (!positions.has(board.id)) continue;
        board.orderByGroup ??= {};
        board.orderByGroup[move.groupId ?? 'none'] = positions.get(board.id);
      }
    }
    const wasUpdated = sortBy === 'updated';
    sortBy = 'manual';
    if (wasUpdated) await fetchFiles();
    else draw();
  });
  function openDrawer() {
    drawer.append(pane);
    document.body.append(drawer);
    drawer.showModal();
    searchTool.focus();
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
      const params = new URLSearchParams({ sort: sortBy === 'manual' ? 'name' : sortBy });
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
  function openSearch() {
    const body = modal('搜索文件或分组');
    const search = input('query', 'search', query);
    search.placeholder = '输入画板名、文件名或分组名';
    form(body, '搜索', async () => {
      query = search.value.trim();
      close();
      await fetchFiles();
    })(field('搜索当前项目文件或分组', search));
    search.focus();
    search.select();
  }
  const creatorKey = (item) => String(item.creatorId ?? 'unknown');
  const creators = new Map();
  function openFilters() {
    const body = modal('排序与筛选');
    const sort = select(
      [
        ['manual', '手动排序'],
        ['name', '按名称'],
        ['updated', '按更新时间']
      ],
      sortBy
    );
    const person = select(
      [['', '全部创建人'], ...[...creators].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'))],
      creator
    );
    form(body, '应用', async () => {
      sortBy = sort.value;
      creator = person.value;
      close();
      await fetchFiles();
    })(field('文件排序', sort), field('创建人', person));
  }
  function change(title, submit, controls, save) {
    const body = modal(title);
    form(body, submit, async (values) => {
      await save(values);
      close();
      await reload();
    })(...controls);
  }
  function createGroup(anchor, parent) {
    const title = parent ? '新建子分组' : '新建分组';
    const pop = el('section', null, 'group-composer');
    pop.popover = 'auto';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', title);
    const name = input('name');
    name.required = true;
    name.maxLength = 120;
    pop.append(el('h3', title), el('p', `创建位置 · ${parent?.path ?? project.name}`, 'muted'));
    const cancel = button('取消', () => pop.hidePopover());
    form(
      pop,
      '保存分组',
      async (values) => {
        await api(base + '/groups', { name: values.get('name'), parentId: parent?.id });
        if (parent) openFolders.add(parent.id);
        if (pop.matches(':popover-open')) pop.hidePopover();
        if (!destroyed) await reload();
      },
      '保存中…'
    )(field('分组名称', name));
    const actions = el('div', null, 'group-composer-actions');
    const save = pop.querySelector('button[type=submit]');
    save.after(actions);
    actions.append(cancel, save);
    anchor.after(pop);
    function position() {
      const rect = anchor.getBoundingClientRect();
      const gap = 8;
      const maxLeft = document.documentElement.clientWidth - pop.offsetWidth - gap;
      const maxTop = window.innerHeight - pop.offsetHeight - gap;
      const beside = pane.getBoundingClientRect().right + gap;
      let left = beside;
      let top = rect.top;
      if (beside > maxLeft) {
        left = rect.right - pop.offsetWidth;
        top = rect.bottom + gap;
        if (top > maxTop) top = rect.top - pop.offsetHeight - gap;
      }
      pop.style.left = `${Math.max(gap, Math.min(left, maxLeft))}px`;
      pop.style.top = `${Math.max(gap, Math.min(top, maxTop))}px`;
    }
    composerEvents?.abort();
    const events = new AbortController();
    composerEvents = events;
    pop.addEventListener('toggle', () => {
      if (!pop.matches(':popover-open')) {
        events.abort();
        pop.remove();
      }
    });
    pop.showPopover({ source: anchor });
    position();
    window.addEventListener('resize', position, { signal: events.signal });
    window.addEventListener('scroll', position, {
      capture: true,
      passive: true,
      signal: events.signal
    });
    name.focus({ preventScroll: true });
  }
  function renameGroup(group) {
    const name = input('name', 'text', group.name);
    name.required = true;
    name.maxLength = 120;
    change('重命名分组', '保存分组', [field('分组名称', name)], (values) =>
      api(`${base}/groups/${group.id}`, { name: values.get('name') }, 'PATCH')
    );
  }
  function groupMenu(group, trigger) {
    const body = actionMenu(trigger, `group-actions-${group.id}`, 'center');
    body.classList.add('group-actions');
    body.addEventListener(
      'click',
      (event) => {
        if (event.target.closest('button')) body.hidePopover();
      },
      true
    );
    body.append(el('p', group.path, 'group-path'));
    if (group.canCreateChild)
      body.append(button('新建子分组', () => createGroup(trigger, group), 'group-add'));
    if (group.canDelete)
      body.append(button('重命名分组', () => renameGroup(group), 'group-rename'));
    if (group.canDelete && groups.some((child) => child.parentId === group.id)) {
      body.append(el('p', '删除此分组前，请先处理其中的子分组。', 'muted'));
    } else if (group.canDelete)
      body.append(
        button(
          '删除分组',
          () => {
            change(
              '删除分组',
              '确认删除分组',
              [el('p', `删除「${group.name}」后，其中的文件将移至未分组。`)],
              async () => {
                await api(`${base}/groups/${group.id}`, null, 'DELETE');
                notice(`已删除分组 ${group.name}`);
              }
            );
          },
          'danger-action'
        )
      );
    return body;
  }
  function move(doc) {
    const target = select(
      [['', '未分组'], ...groups.filter((g) => g.canDelete).map((g) => [g.id, g.path])],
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
    const body = actionDialog('删除设计文件');
    const identity = el('div', null, 'dialog-file-identity');
    identity.append(el('strong', doc.name));
    const creator = signature(doc.creatorName, doc.creatorRemoved);
    const details = [
      doc.creatorPosition && `#${doc.creatorPosition}`,
      creator && `创建人 ${creator}`
    ].filter(Boolean);
    if (details.length) identity.append(el('small', details.join(' · '), 'muted'));
    dialogForm(
      body,
      [
        identity,
        el(
          'p',
          `将永久删除此文件、${review.versions} 个交付版本和 ${review.comments} 条标注。`,
          'muted'
        )
      ],
      '确认删除文件',
      '正在删除…',
      async () => {
        await api(route, { token: review.token }, 'DELETE');
        if (body.closest('dialog[open]')) close();
        notice(`已删除设计文件 ${doc.name}`);
        await reload();
      },
      true
    );
  }
  function documentLabel(doc) {
    return [
      doc.name,
      doc.creatorPosition && `#${doc.creatorPosition}`,
      signature(doc.creatorName, doc.creatorRemoved)
    ]
      .filter(Boolean)
      .join(' · ');
  }
  async function openEntry(doc) {
    const opened = await openFile(doc.id, null, null, { group: doc.groupId ?? 'none' });
    if (opened && drawer.open) drawer.close();
  }
  function entryLabel(choice, name, doc) {
    const author = signature(doc.creatorName, doc.creatorRemoved) ?? '未知';
    const creator = el('small', author, 'file-creator');
    creator.title = `创建人 · ${author}`;
    choice.append(el('span', name, 'file-name'), creator);
    choice.title = [name, name !== doc.name && doc.name, creator.title].filter(Boolean).join(' · ');
    choice.setAttribute('aria-description', choice.title);
  }
  function boardRow(doc, board, groupId) {
    const row = el('div', null, 'canvas-board-row');
    const locate = () => {
      selectBoard(board.id, groupId, true);
      if (drawer.open) drawer.close();
    };
    const entry = button(
      '',
      (event) => {
        const additive = event.ctrlKey || event.metaKey;
        if (!event.shiftKey && !additive) {
          rangeAnchor = board.id;
          anchorGroup = groupId;
          return selectBoard(board.id, groupId);
        }
        const order = [...list.querySelectorAll('.canvas-board-link')];
        const next = new Set(additive ? selectedBoards : []);
        if (event.shiftKey) {
          const anchor =
            order.find(
              (node) =>
                Number(node.dataset.boardId) === rangeAnchor &&
                node.dataset.boardGroup === String(anchorGroup)
            ) ??
            order.find((node) => Number(node.dataset.boardId) === rangeAnchor) ??
            entry;
          const start = order.indexOf(anchor),
            end = order.indexOf(entry);
          for (const node of order.slice(Math.min(start, end), Math.max(start, end) + 1))
            next.add(Number(node.dataset.boardId));
        } else {
          rangeAnchor = board.id;
          anchorGroup = groupId;
          if (!next.delete(board.id)) next.add(board.id);
        }
        selectBoard(board.id, groupId, false, [...next]);
      },
      'canvas-board-link'
    );
    entry.ondblclick = (event) => {
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey) locate();
    };
    entry.onkeydown = (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        locate();
      }
    };
    entry.dataset.boardId = board.id;
    entry.dataset.boardGroup = groupId;
    entry.id = `file-board-${board.id}-${groupId ?? 'none'}`;
    entry.setAttribute('aria-label', `选择画板 ${board.name}`);
    entry.setAttribute('aria-pressed', String(selectedBoards.has(board.id)));
    entry.append(
      lineIcon(
        'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm-2 14 5-5 4 4 3-3 6 5 M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z',
        'board-icon'
      )
    );
    entryLabel(entry, board.name, doc);
    if (board.sourceArchive)
      entry.title += ` · ${board.sourceArchive.replace(/\.zip$/i, '')} · PS 图层 #${board.sourceLayer ?? board.key}`;
    if (board.canEdit) {
      entry.classList.add('sortable');
      entry.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
      const grip = el('span', null, 'board-grip');
      grip.setAttribute('aria-hidden', 'true');
      entry.prepend(grip);
      entry.title += '（拖动或 Alt + ↑↓ 排序，双击定位）';
    } else entry.title += '（双击定位）';
    const manage = el('button', '···', 'file-more');
    manage.type = 'button';
    manage.title = `${board.name} 的更多操作`;
    manage.setAttribute('aria-label', manage.title);
    row.dataset.actionGroup = groupId ?? 'none';
    const menu = actions.createMenu(manage, doc, board, groupId);
    menu.append(button('定位画板', locate));
    menu.addEventListener('click', (event) => {
      if (event.target.parentNode === menu && event.target.matches('button')) menu.hidePopover();
    });
    row.append(entry, manage, menu);
    return row;
  }
  // A live project update may redraw the tree between focusing a destination
  // and pressing Paste. The same board can have one row in each of several groups.
  function focusedControl() {
    const focused = document.activeElement;
    return list.contains(focused) && focused.id ? focused.id : undefined;
  }
  function restoreFocus(id) {
    if (id) list.querySelector(`#${CSS.escape(id)}`)?.focus({ preventScroll: true });
  }
  function draw() {
    sorting.cancel();
    const focus = focusedControl();
    list.replaceChildren();
    const filtering = Boolean(query);
    const ungrouped = { id: null, name: '未分组' };
    const matchesGroup = (group) =>
      (group.path ?? group.name).toLowerCase().includes(query.toLowerCase());
    active.replaceChildren();
    if (query)
      active.append(
        button(
          `搜索 · ${query} ×`,
          () => {
            query = '';
            return fetchFiles();
          },
          'filter-chip'
        )
      );
    if (creator)
      active.append(
        button(
          `创建人 · ${creators.get(creator)} ×`,
          () => {
            creator = '';
            draw();
          },
          'filter-chip'
        )
      );
    active.hidden = !active.childElementCount;
    searchTool.classList.toggle('applied', filtering);
    filterTool.classList.toggle('applied', Boolean(creator) || sortBy !== 'manual');
    const groupsById = new Map(groups.map((g) => [g.id, g]));
    const selectedFolders = new Set(folderScope());
    const comparing = Array.isArray(history.state?.compareFolders);
    compareTool.setAttribute('aria-pressed', String(comparing));
    compareTool.textContent = comparing ? '退出多选' : '多选';
    const scopeKey = JSON.stringify([comparing, [...selectedFolders]]);
    if (scopeKey !== lastScope) {
      lastScope = scopeKey;
      openFolders.clear();
      for (const id of selectedFolders) {
        if (id === 'none') openFolders.add(null);
        for (let node = groupsById.get(Number(id)); node; node = groupsById.get(node.parentId))
          openFolders.add(node.id);
      }
    }
    const matchesGroupCreator = (group) => group.id !== null && creatorKey(group) === creator;
    const children = new Map();
    for (const group of groups) {
      if (!children.has(group.parentId)) children.set(group.parentId, []);
      children.get(group.parentId).push(group);
    }
    const filesByGroup = new Map();
    const canvasDocs = new Map((sourceDocs || []).map((d) => [d.id, d]));
    const searchText = query.toLowerCase();
    for (const file of files) {
      const canvasDoc = canvasDocs.get(file.id);
      const groupsForFile = new Map();
      for (const board of canvasDoc?.boards ?? []) {
        for (const groupId of board.groupIds ?? [file.groupId]) {
          if (!groupsForFile.has(groupId)) groupsForFile.set(groupId, []);
          groupsForFile.get(groupId).push(board);
        }
      }
      if (!groupsForFile.size && !canvasDoc?.hasHiddenBoards) groupsForFile.set(file.groupId, []);
      for (const [groupId, members] of groupsForFile) {
        const group = groupsById.get(groupId) ?? ungrouped;
        if (creator && !matchesGroupCreator(group) && creatorKey(file) !== creator) continue;
        let boards = members;
        if (filtering && !file.name.toLowerCase().includes(searchText) && !matchesGroup(group)) {
          boards = members.filter((b) => b.name.toLowerCase().includes(searchText));
          if (!boards.length) continue;
        }
        if (!filesByGroup.has(groupId)) filesByGroup.set(groupId, []);
        filesByGroup.get(groupId).push({ file, boards });
      }
    }
    const visible = new Set();
    for (const group of [...groups, ungrouped]) {
      if (
        !filesByGroup.has(group.id) &&
        ((creator && !matchesGroupCreator(group)) || (filtering && !matchesGroup(group)))
      )
        continue;
      for (let node = group; node && !visible.has(node.id); node = groupsById.get(node.parentId))
        visible.add(node.id);
    }
    const fileCounts = new Map();
    const boardCounts = new Map();
    for (const [groupId, items] of filesByGroup) {
      if (!visible.has(groupId)) continue;
      let id = groupId;
      do {
        if (!fileCounts.has(id)) fileCounts.set(id, new Set());
        if (!boardCounts.has(id)) boardCounts.set(id, new Set());
        for (const { file, boards } of items) {
          fileCounts.get(id).add(file.id);
          for (const board of boards) boardCounts.get(id).add(board.id);
        }
        id = groupsById.get(id)?.parentId;
      } while (id != null);
    }
    function drawGroup(group, container) {
      if (!visible.has(group.id)) return;
      const items = filesByGroup.get(group.id) ?? [];
      const count = fileCounts.get(group.id)?.size ?? 0;
      const subgroups = group.id === null ? [] : (children.get(group.id) ?? []);
      const block = el('section', null, 'file-group'),
        bar = el('div', null, 'file-group-head');
      const expanded = filtering || Boolean(creator) || openFolders.has(group.id);
      const toggle = button(
        '',
        () => {
          if (filtering || creator) return;
          if (expanded) openFolders.delete(group.id);
          else openFolders.add(group.id);
          draw();
          list.querySelector(`[data-group="${group.id}"]`).focus();
        },
        'file-group-toggle'
      );
      toggle.dataset.group = group.id;
      toggle.id = `file-toggle-${group.id ?? 'none'}`;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-label', group.name + '，' + count + ' 个文件');
      const folder = lineIcon(
        'M2.5 9V6a2 2 0 0 1 2-2h5l2.5 3h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V9Zm0 1h19',
        'group-folder'
      );
      toggle.append(lineIcon('m9 5 7 7-7 7', 'group-chevron'));
      let author;
      if (group.id !== null) {
        author = el(
          'span',
          signature(group.creatorName, group.creatorRemoved) ?? '创建人未知',
          'group-creator'
        );
        author.title = `创建人 · ${signature(group.creatorName, group.creatorRemoved) ?? '未知'}`;
        toggle.setAttribute('aria-description', author.title);
      }
      toggle.append(el('small', String(count)));
      bar.append(toggle);
      const groupChoice = button(
        '',
        () => {
          if (comparing) {
            const next = new Set(selectedFolders);
            const id = String(group.id ?? 'none');
            if (!next.delete(id)) next.add(id);
            selectGroup(group.id, [...next]);
          } else {
            if (drawer.open) drawer.close();
            openFolders.add(group.id);
            selectGroup(group.id);
          }
        },
        'group-canvas-choice'
      );
      groupChoice.append(folder, el('span', group.name, 'group-name'));
      if (author) groupChoice.append(author);
      groupChoice.append(el('small', boardCounts.get(group.id)?.size || 0));
      groupChoice.dataset.canvasGroup = group.id ?? 'none';
      groupChoice.id = `file-group-${group.id ?? 'none'}`;
      groupChoice.setAttribute('aria-label', group.name);
      const selected = selectedFolders.has(String(group.id ?? 'none'));
      if (comparing) {
        const mark = el('span', selected ? '✓' : '', 'folder-check');
        mark.setAttribute('aria-hidden', 'true');
        groupChoice.prepend(mark);
      }
      groupChoice.setAttribute('aria-pressed', selected);
      block.classList.toggle('canvas-group-selected', selected);
      bar.append(groupChoice);
      block.append(bar);
      if (group.canDelete || group.canCreateChild) {
        const manage = el('button', '···', 'file-more');
        manage.type = 'button';
        manage.setAttribute('aria-label', '管理分组 ' + group.name);
        bar.append(manage, groupMenu(group, manage));
      }
      if (expanded) {
        const nested = el('div', null, 'nested-groups');
        for (const child of subgroups) drawGroup(child, nested);
        if (nested.childElementCount) block.append(nested);
        const rows = items.flatMap(({ file, boards }) =>
          boards.length ? boards.map((board) => ({ file, board })) : [{ file }]
        );
        if (sortBy === 'manual') sortBoardRows(rows, group.id);
        for (const { file: d, board } of rows) {
          if (board) {
            block.append(boardRow(d, board, group.id));
            continue;
          }
          const row = el('div', null, 'file-line');
          const choice = button('', () => openEntry(d), 'doc-link');
          choice.setAttribute('aria-label', d.name);
          entryLabel(choice, d.name, d);
          row.append(choice);
          if (d.canEdit) {
            const edit = button('↗', () => move(d), 'file-more');
            edit.setAttribute('aria-label', '移动文件 ' + d.name);
            edit.title = edit.getAttribute('aria-label');
            row.append(edit);
          }
          if (d.canDelete) {
            const remove = button('删除', () => removeFile(d), 'file-more file-remove');
            remove.title = `删除文件 ${documentLabel(d)}`;
            remove.setAttribute('aria-label', remove.title);
            row.append(remove);
          }
          block.append(row);
        }
        if (!items.length && !nested.childElementCount)
          block.append(el('p', '暂无文件', 'group-empty'));
      }
      container.append(block);
    }
    for (const group of children.get(null) ?? []) drawGroup(group, list);
    drawGroup(ungrouped, list);
    if (!list.childElementCount)
      list.append(
        el('p', '没有匹配的文件或分组'),
        button('清空搜索', () => {
          query = '';
          creator = '';
          return fetchFiles();
        })
      );
    restoreFocus(focus);
  }
  return {
    trigger,
    isSorting: sorting.isSaving,
    focusedControl,
    get selectedBoards() {
      return selectedBoards;
    },
    get groupSelected() {
      return pane.classList.contains('group-selection');
    },
    setSelectedBoards(ids, folder = false) {
      selectedBoards = new Set(ids);
      if (selectedBoards.size <= 1) [rangeAnchor] = selectedBoards;
      pane.classList.toggle('group-selection', folder);
      for (const row of list.querySelectorAll('.canvas-board-link'))
        row.setAttribute('aria-pressed', String(selectedBoards.has(Number(row.dataset.boardId))));
      for (const choice of list.querySelectorAll('[data-canvas-group]')) {
        const selected = folderScope().includes(choice.dataset.canvasGroup);
        choice.setAttribute('aria-pressed', String(selected));
        choice.closest('.file-group').classList.toggle('canvas-group-selected', selected);
      }
    },
    mount(container, docs, groupList, focus) {
      host = container;
      if (!drawer.open) host.append(pane);
      if (!docs) {
        list.replaceChildren();
        return;
      }
      if (groups !== groupList || sourceDocs !== docs) {
        groups = groupList;
        creators.clear();
        const visibleDocs = docs.filter((d) => d.boards?.length || !d.hasHiddenBoards);
        for (const item of [...groups, ...visibleDocs])
          creators.set(
            creatorKey(item),
            signature(item.creatorName, item.creatorRemoved) ?? '创建人未知'
          );
        if (creator && !creators.has(creator)) creator = '';
      }
      if (sourceDocs !== docs) {
        sourceDocs = docs;
        fetchFiles();
      } else draw();
      restoreFocus(focus);
    },
    destroy() {
      destroyed = true;
      sorting.cancel();
      actions.destroy();
      composerEvents?.abort();
      ticket++;
      narrow.removeEventListener('change', resize);
      host = null;
      if (drawer.open) drawer.close();
      drawer.remove();
    }
  };
}
