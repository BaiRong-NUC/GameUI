import { avatar } from '../identity/avatars.js';
import { roleName } from '../identity/roles.js';
import { actionDialog, dialogForm } from '../shared/action-dialog.js';
import { api, close, el, input, notice } from '../shared/ui.js';

export async function notifyCommentMembers(endpoint, projectId, currentUserId) {
  const panel = actionDialog('通知成员');
  const loading = el('p', '正在读取项目成员…', 'muted');
  panel.append(loading);
  const open = () => panel.isConnected && panel.closest('dialog').open;
  let project;
  try {
    project = await api(`/projects/${projectId}`);
  } catch (error) {
    loading.textContent = error.message;
    return;
  }
  if (!open()) return;
  const members = project.members.filter((person) => person.id !== currentUserId);
  if (!members.length) {
    loading.textContent = '项目中没有其他成员';
    return;
  }
  loading.remove();
  const search = input('search', 'search');
  search.placeholder = '搜索项目成员';
  search.setAttribute('aria-label', search.placeholder);
  const all = input('all', 'checkbox');
  const allRow = el('label', null, 'person-line');
  const count = el('small', null, 'person-roles');
  allRow.append(el('strong', '通知全项目'), count, all);
  all.setAttribute('aria-label', '通知全项目');
  const list = el('div', null, 'people-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', '选择项目成员');
  const selected = new Set();
  const leads = new Set(project.leads.map((p) => p.id));
  const rows = members.map((person) => {
    const row = el('label', null, 'person-line');
    const check = input('member', 'checkbox');
    check.setAttribute('aria-label', person.name);
    const role = person.admin
      ? '管理员'
      : leads.has(person.id)
        ? '项目管理员'
        : roleName[person.role];
    row.append(avatar(person), el('strong', person.name), el('small', role, 'person-roles'), check);
    check.onchange = () => {
      if (check.checked) selected.add(person.id);
      else selected.delete(person.id);
      update();
    };
    list.append(row);
    return { person, row, check };
  });
  const empty = el('p', '没有匹配的项目成员', 'people-empty');
  list.append(empty);
  dialogForm(panel, [search, allRow, list], '发送通知', '发送中…', async () => {
    panel.inert = true;
    try {
      const result = await api(endpoint, { recipients: all.checked ? 'all' : [...selected] });
      if (open()) close();
      notice(result.sent ? `已通知 ${result.sent} 位项目成员` : '所选成员已收到过这条评论通知');
    } finally {
      panel.inert = false;
    }
  });
  const submit = panel.querySelector('[type=submit]');
  function update() {
    const term = search.value.trim().toLowerCase();
    let matches = 0;
    for (const { person, row, check } of rows) {
      row.hidden = !person.name.toLowerCase().includes(term);
      if (!row.hidden) matches++;
      check.checked = all.checked || selected.has(person.id);
      check.disabled = all.checked;
    }
    empty.hidden = matches > 0;
    const total = all.checked ? members.length : selected.size;
    count.textContent = `已选 ${total} 人`;
    submit.disabled = total === 0;
  }
  all.onchange = search.oninput = update;
  update();
  search.focus();
}
