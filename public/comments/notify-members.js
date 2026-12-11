import { avatar } from '../identity/avatars.js';
import { roleName } from '../identity/roles.js';
import { actionDialog, dialogForm } from '../shared/action-dialog.js';
import { api, close, el, input, notice } from '../shared/ui.js';

export async function notifyCommentMembers(endpoint, projectId, currentUserId) {
  const panel = actionDialog('通知成员');
  const loading = el('p', '正在读取项目成员…', 'muted');
  panel.append(loading);
  const open = () => panel.isConnected && panel.closest('dialog').open;
  let project, recipients;
  try {
    [project, recipients] = await Promise.all([api(`/projects/${projectId}`), api(endpoint)]);
  } catch (error) {
    loading.textContent = error.message;
    return;
  }
  if (!open()) return;
  const history = new Map(recipients.map((person) => [person.id, person]));
  const roster = new Map(project.members.map((person) => [person.id, person]));
  const members = [
    ...project.members.filter((person) => person.id !== currentUserId || history.has(person.id)),
    ...recipients.filter((person) => !roster.has(person.id))
  ];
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
    const delivery = history.get(person.id);
    const selectable = roster.has(person.id) && person.id !== currentUserId && !delivery?.sentByMe;
    const role = person.admin
      ? '管理员'
      : leads.has(person.id)
        ? '项目管理员'
        : roleName[person.role];
    row.append(avatar(person), el('strong', person.name));
    if (delivery)
      row.append(el('small', delivery.sentByMe ? '你已通知' : '已通知', 'recipient-notified'));
    row.append(
      el('small', person.id === currentUserId ? '我' : (role ?? '已移出项目'), 'person-roles')
    );
    if (selectable) row.append(check);
    check.onchange = () => {
      if (check.checked) selected.add(person.id);
      else selected.delete(person.id);
      update();
    };
    list.append(row);
    return { person, row, check, selectable };
  });
  const available = rows.filter((entry) => entry.selectable).length;
  all.disabled = available === 0;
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
    for (const { person, row, check, selectable } of rows) {
      row.hidden = !person.name.toLowerCase().includes(term);
      if (!row.hidden) matches++;
      check.checked = selectable && (all.checked || selected.has(person.id));
      check.disabled = all.checked;
    }
    empty.hidden = matches > 0;
    const total = all.checked ? available : selected.size;
    count.textContent = `已通知 ${history.size} 人 · 已选 ${total} 人`;
    submit.disabled = total === 0;
  }
  all.onchange = search.oninput = update;
  update();
  search.focus();
}
