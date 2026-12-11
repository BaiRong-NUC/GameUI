import { actionDialog, dialogForm } from '../shared/action-dialog.js';
import { actionMenu } from '../shared/action-menu.js';
import { api, button, close, el, field, input, notice } from '../shared/ui.js';
import { notifyBoardMembers } from './board-notify.js';
import { deletionPage, ownsDeletionPage, rememberCanvasAction } from '../boards/canvas-undo.js';

const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

// Each level is a native popover so the scrolling sidebar and mobile drawer cannot clip it.
function menuKeys(event) {
  const menu = event.currentTarget;
  if (event.target.closest('.board-action-menu') !== menu) return;
  const options = [...menu.querySelectorAll('button:enabled')].filter(
    (b) => b.closest('.board-action-menu') === menu && b.getClientRects().length
  );
  const index = options.indexOf(document.activeElement);
  let target;
  if (event.key === 'ArrowDown') target = options[(index + 1) % options.length];
  else if (event.key === 'ArrowUp') target = options[(index > 0 ? index : options.length) - 1];
  else if (event.key === 'Home') target = options[0];
  else if (event.key === 'End') target = options.at(-1);
  else return;
  event.preventDefault();
  event.stopPropagation();
  target?.focus();
}

function dismissOtherBranches(event) {
  if (event.pointerType && event.pointerType !== 'mouse') return;
  const menu = event.target.closest('.board-action-menu');
  if (menu !== event.currentTarget) return;
  for (const submenu of menu.querySelectorAll('.board-action-submenu:popover-open')) {
    const branch = submenu.parentElement;
    if (branch.closest('.board-action-menu') === menu && !branch.contains(event.target))
      submenu.hidePopover();
  }
}

function positionSubmenu(children) {
  const rect = children.parentElement.getBoundingClientRect();
  const width = children.offsetWidth;
  const limit = document.documentElement.clientWidth - width - 4;
  const left =
    rect.right <= limit ? rect.right : rect.left >= width + 4 ? rect.left - width : limit;
  children.style.left = `${Math.max(4, left)}px`;
  children.style.top = `${Math.max(4, Math.min(rect.top - 4, innerHeight - children.offsetHeight - 4))}px`;
}

function flyout(parent, label, populate, choose) {
  const row = el('div', null, 'board-action-branch');
  const children = el('div', null, 'board-action-menu board-action-submenu');
  children.popover = 'auto';
  children.setAttribute('aria-label', label);
  children.setAttribute('role', 'group');
  const main = button(label, choose || (() => open(true)));
  const trigger = choose ? button('', () => open(true), 'board-action-expand') : main;
  trigger.setAttribute('aria-expanded', 'false');
  if (choose) trigger.setAttribute('aria-label', `展开 ${label}`);
  trigger.classList.add('has-submenu');
  row.append(main);
  if (choose) row.append(trigger);
  row.append(children);
  parent.append(row);

  function open(focus) {
    if (!children.matches(':popover-open')) {
      children.replaceChildren();
      const back = button('返回', () => dismiss(), 'board-action-back');
      children.append(back);
      populate(children);
      children.showPopover({ source: trigger });
      trigger.setAttribute('aria-expanded', 'true');
      positionSubmenu(children);
    }
    if (focus) children.querySelector('button:enabled:not(.board-action-back)')?.focus();
  }
  function dismiss() {
    children.hidePopover();
    trigger.focus();
  }
  children.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'closed') trigger.setAttribute('aria-expanded', 'false');
  });
  children.addEventListener('pointerover', dismissOtherBranches);
  children.addEventListener('focusin', dismissOtherBranches);
  row.onpointerenter = (e) => {
    if (e.pointerType === 'mouse' && !matchMedia('(max-width: 600px)').matches) open(false);
  };
  row.onkeydown = (e) => {
    if (e.key === 'ArrowRight' && (e.target === main || e.target === trigger)) {
      e.preventDefault();
      open(true);
    }
  };
  children.onkeydown = (e) => {
    if (e.target.closest('.board-action-menu') !== children) return;
    if (e.key === 'ArrowLeft' || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    } else menuKeys(e);
  };
  return row;
}

export function boardActions({
  project,
  getDocs,
  getGroups,
  getSelection,
  getHistory,
  reload,
  drawer
}) {
  const base = `/projects/${project.id}`;
  const canUpload = project.permissions.includes('upload');
  const pendingPastes = new Map();
  let clipboard = [],
    active,
    busy = false;
  const events = new AbortController();
  function allowed(ids, action) {
    if (!canUpload || !ids.length) return false;
    const boards = getDocs().flatMap((doc) => doc.boards ?? []);
    // Copies read the source. The service separately authorizes the destination group.
    const permission = { delete: 'canDelete', rename: 'canEdit', move: 'canEdit', add: 'canEdit' }[
      action
    ];
    const available = new Set(
      boards.filter((board) => !permission || board[permission]).map((board) => board.id)
    );
    return ids.every((id) => available.has(id));
  }
  function writableGroup(id) {
    return canUpload && (id == null || getGroups().some((g) => g.id === id && g.canDelete));
  }
  function targets(board) {
    const selected = getSelection();
    return !selected.has(board.id) ? [board.id] : [...selected];
  }
  function snapshot(ids) {
    const selected = new Set(ids);
    const expected = {};
    for (const doc of getDocs()) {
      for (const board of doc.boards ?? []) {
        if (selected.has(board.id) && typeof board.stateToken === 'string')
          expected[board.id] = board.stateToken;
      }
    }
    // The server accepts either a complete map for the batch or the legacy payload.
    return Object.keys(expected).length === selected.size ? { ids, expected } : { ids };
  }
  function copy(ids) {
    clipboard = [...ids];
    notice(`已复制 ${ids.length} 个画板`);
  }
  async function paste(ids, groupId) {
    const key = JSON.stringify([groupId, ids]);
    let requestId = pendingPastes.get(key);
    if (!requestId) {
      // getRandomValues is also available on plain HTTP LAN origins.
      requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join('');
      pendingPastes.set(key, requestId);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await api(`${base}/canvas-board-copies`, { ids, groupId, requestId });
        pendingPastes.delete(key);
        return;
      } catch (error) {
        if (error.status && error.status < 500 && error.status !== 408) {
          pendingPastes.delete(key);
          throw error;
        }
        if (attempt || error.status || events.signal.aborted) {
          throw Error('未收到粘贴确认，请在同一分组重试。', { cause: error });
        }
      }
    }
  }
  async function save(action, selection, extra = {}, dialog) {
    if (busy) return;
    const { ids } = selection;
    if (!allowed(ids, action)) throw Error('所选画板已变化或无操作权限');
    busy = true;
    try {
      if (action === 'paste') await paste(ids, extra.groupId);
      else {
        const history = action === 'delete' && getHistory();
        if (action === 'delete') extra = { ...extra, page: await deletionPage(project.id) };
        const result = await api(
          `${base}/canvas-boards`,
          { ...selection, action, ...extra },
          'PUT'
        );
        if (history && result.undoToken && ownsDeletionPage(extra.page))
          rememberCanvasAction(history, { undoToken: result.undoToken });
      }
      if (dialog?.isConnected && dialog.closest('dialog[open]')) close();
      if (action === 'delete' && drawer.open) drawer.close();
      if (!events.signal.aborted) await reload();
      if (!events.signal.aborted) {
        const count = `${ids.length} 个画板`;
        notice(
          {
            rename: '画板已重命名',
            move: `已移动 ${count}`,
            add: `已将 ${count} 添加至分组`,
            paste: `已粘贴 ${count}`,
            delete: `已删除 ${count}，可在画布右下角撤销`
          }[action]
        );
      }
    } catch (error) {
      if (error.status !== 409 || events.signal.aborted) throw error;
      if (dialog?.isConnected && dialog.closest('dialog[open]')) {
        const footer = dialog.querySelector('.dialog-actions');
        if (!footer.querySelector('.board-action-refresh')) {
          footer.prepend(
            button(
              '刷新画板',
              async () => {
                close();
                await reload();
              },
              'board-action-refresh'
            )
          );
        }
      } else await reload();
      if (!error.message.includes('刷新')) error.message += '，请核对或刷新后重试';
      throw error;
    } finally {
      busy = false;
    }
  }
  function askName(action, selection, initial = '') {
    const rename = action === 'rename';
    const body = actionDialog(rename ? '重命名' : '新建组');
    body.classList.add('board-name-dialog');
    const name = input('name', 'text', initial);
    name.required = true;
    name.maxLength = 120;
    dialogForm(body, [field('名称', name)], '确定', '保存中…', async () => {
      const value = name.value.trim();
      if (!value) throw Error('请输入名称');
      if (rename && value === initial) return close();
      await save(action, selection, rename ? { name: value } : { newGroupName: value }, body);
    });
    name.focus();
    name.select();
  }
  function remove(selection) {
    const body = actionDialog('删除画板');
    dialogForm(
      body,
      [
        el(
          'p',
          `确定删除选中的 ${selection.ids.length} 个画板？离开项目画布后撤销失效，系统将清理草稿中这些画板独占的文件。`
        )
      ],
      '删除',
      '删除中…',
      () => save('delete', selection, {}, body),
      true
    );
  }

  function createMenu(manage, doc, board, groupId) {
    const menu = actionMenu(manage, `board-actions-${board.id}-${groupId ?? 'none'}`, 'start');
    menu.classList.add('board-action-menu');
    menu.setAttribute('role', 'group');
    menu.addEventListener('pointerover', dismissOtherBranches);
    menu.addEventListener('focusin', dismissOtherBranches);
    const commands = el('div', null, 'board-action-commands');
    function invoke(action) {
      return () => {
        menu.hidePopover();
        return action();
      };
    }
    function item(container, label, action, enabled = true, shortcut = '') {
      const control = button(label, invoke(action));
      control.disabled = !enabled;
      if (shortcut) {
        const key = el('kbd', shortcut);
        key.setAttribute('aria-hidden', 'true');
        control.append(key);
      }
      container.append(control);
      return control;
    }
    menu.append(commands, el('hr'));
    menu.addEventListener('beforetoggle', (e) => {
      if (e.newState === 'closed') {
        if (active?.menu === menu) active = null;
        return;
      }
      const ids = targets(board);
      const selection = snapshot(ids);
      const canEdit = allowed(ids, 'rename');
      active = { menu, selection, groupId };
      commands.replaceChildren();
      item(
        commands,
        '重命名',
        () => askName('rename', selection, board.name),
        canEdit && ids.length === 1
      );
      commands.append(el('hr'));
      function groupList(container, action, parentId = null) {
        const groups = getGroups();
        const choose = (id) => save(action, selection, { groupId: id });
        if (parentId === null) {
          item(container, '新建组', () => askName(action, selection));
          container.append(el('hr'));
          item(container, '未分组', () => choose(null));
        }
        for (const g of groups.filter((g) => g.parentId == parentId)) {
          if (groups.some((child) => child.parentId === g.id)) {
            const branch = flyout(
              container,
              g.name,
              (sub) => groupList(sub, action, g.id),
              invoke(() => choose(g.id))
            );
            branch.firstElementChild.disabled = !writableGroup(g.id);
          } else item(container, g.name, () => choose(g.id), writableGroup(g.id));
        }
        if (parentId === null) {
          container.append(
            el('hr'),
            el(
              'p',
              action === 'move'
                ? '从归属的所有分组中移出，移动到新分组中'
                : '保留原分组，并同时添加到新分组中',
              'board-group-tip'
            )
          );
        }
      }
      for (const [action, label] of [
        ['move', '移动至分组'],
        ['add', '添加至分组']
      ]) {
        if (canEdit) flyout(commands, label, (sub) => groupList(sub, action));
        else item(commands, label, null, false);
      }
      item(
        commands,
        '通知项目成员',
        () => notifyBoardMembers(project, doc, board),
        project.permissions.includes('notify') && ids.length === 1
      );
      commands.append(el('hr'));
      item(commands, '复制', () => copy(ids), allowed(ids, 'copy'), `${modifier} C`);
      item(
        commands,
        '粘贴',
        () => save('paste', { ids: clipboard }, { groupId }),
        allowed(clipboard, 'paste') && writableGroup(groupId),
        `${modifier} V`
      );
      commands.append(el('hr'));
      item(commands, '删除', () => remove(selection), allowed(ids, 'delete'), 'Del').classList.add(
        'board-delete'
      );
    });
    menu.onkeydown = menuKeys;
    manage.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      menu.showPopover({ source: manage });
      requestAnimationFrame(() => menu.querySelector('button:enabled')?.focus());
    });
    return menu;
  }

  function shortcut(e) {
    const key = e.key.toLowerCase();
    const modified = e.ctrlKey || e.metaKey;
    if (!(modified ? ['c', 'v'].includes(key) : key === 'delete')) return;
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.repeat ||
      e.altKey ||
      e.shiftKey ||
      busy ||
      e.target.isContentEditable ||
      e.target.closest?.('input,textarea,select,[role=textbox]') ||
      document.querySelector('dialog[open]:not(.file-drawer)') ||
      (document.querySelector(':popover-open') && !active?.menu.matches(':popover-open')) ||
      !window.getSelection()?.isCollapsed
    )
      return;
    if (drawer.open && !drawer.contains(e.target)) return;
    const context = active?.menu.matches(':popover-open') ? active : null;
    const ids = key === 'v' ? clipboard : (context?.selection.ids ?? [...getSelection()]);
    if (!allowed(ids, key === 'c' ? 'copy' : key === 'v' ? 'paste' : 'delete')) return;
    const rowGroup =
      e.target.closest?.('.canvas-board-row')?.dataset.actionGroup ??
      e.target.closest?.('[data-canvas-group]')?.dataset.canvasGroup;
    const urlGroup = new URLSearchParams(location.search).get('group');
    const groupId = context ? context.groupId : Number(rowGroup ?? urlGroup) || null;
    if (key === 'v' && !writableGroup(groupId)) return;
    e.preventDefault();
    context?.menu.hidePopover();
    if (key === 'c') copy(ids);
    else if (key === 'v') save('paste', { ids }, { groupId }).catch((err) => notice(err.message));
    else remove(context?.selection ?? snapshot(ids));
  }
  window.addEventListener('keydown', shortcut, { signal: events.signal });
  function reposition() {
    for (const submenu of active?.menu.querySelectorAll('.board-action-submenu:popover-open') ?? [])
      positionSubmenu(submenu);
  }
  window.addEventListener('resize', reposition, { signal: events.signal });
  window.addEventListener('scroll', reposition, {
    capture: true,
    passive: true,
    signal: events.signal
  });
  return { createMenu, destroy: () => events.abort() };
}
