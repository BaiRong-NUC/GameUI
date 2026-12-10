import { avatar } from '../identity/avatars.js';
import { roleName } from '../identity/roles.js';
import { actionDialog, dialogForm } from '../shared/action-dialog.js';
import { api, close, el, field, input, notice } from '../shared/ui.js';

export async function notifyBoardMembers(project, doc, board) {
  const panel = actionDialog('通知项目成员');
  const release = doc.releases?.[0]; // Canvas rows come from the document's newest visible version.
  const active = () => panel.isConnected && panel.closest('dialog').open;
  if (!release || !board?.id) {
    panel.append(el('p', '画板已变化，请刷新项目画布。'));
    return;
  }
  const identity = el('div', null, 'dialog-file-identity');
  identity.append(
    el('strong', board.name),
    el(
      'small',
      `${project.name} / ${doc.name} · V${release.number}${release.confirmed ? '' : ' 草稿'}`,
      'muted'
    )
  );
  const loading = el('p', '正在读取项目成员…', 'muted');
  panel.append(identity, loading);
  let session, roster;
  try {
    [session, roster] = await Promise.all([api('/session'), api(`/projects/${project.id}`)]);
  } catch (error) {
    loading.textContent = error.message;
    return;
  }
  if (!active()) return;
  if (!roster.permissions.includes('comment')) {
    loading.textContent = '当前角色没有发送画板通知的权限。';
    return;
  }
  loading.remove();
  const leads = new Set(roster.leads.map((person) => person.id));
  const list = el('div', null, 'people-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', '收件人');
  for (const person of roster.members) {
    if (person.id === session.user?.id) continue;
    const manager = leads.has(person.id) || person.role === 'owner';
    const check = input('recipient', 'checkbox', String(person.id));
    check.disabled = !release.confirmed && !(person.admin || manager || person.role === 'designer');
    check.setAttribute('aria-label', person.name);
    const role = person.admin ? '管理员' : manager ? '项目管理员' : roleName[person.role];
    const row = el('label', null, 'person-line');
    row.append(
      avatar(person),
      el('strong', person.name),
      el('small', check.disabled ? '无草稿权限' : role, 'person-roles'),
      check
    );
    list.append(row);
  }
  if (!list.children.length) list.append(el('p', '项目中没有其他成员', 'people-empty'));
  const count = el('span', '收件人（可多选）');
  const message = el('textarea');
  message.name = 'note';
  message.rows = 3;
  message.maxLength = 1500;
  let previousPayload, requestId;
  dialogForm(
    panel,
    [count, list, field('附言（选填）', message)],
    '发送通知',
    '发送中…',
    async (values) => {
      const recipients = values.getAll('recipient').map(Number);
      if (!recipients.length) throw Error('请至少选择一位收件人');
      const payload = {
        doc: doc.id,
        release: release.id,
        board: board.id,
        recipients,
        note: values.get('note').trim()
      };
      const serialized = JSON.stringify(payload);
      if (serialized !== previousPayload) {
        // getRandomValues also works on the Hub's plain HTTP LAN origin.
        requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
          n.toString(16).padStart(2, '0')
        ).join('');
        previousPayload = serialized;
      }
      list.inert = true;
      message.readOnly = true;
      try {
        const result = await api(`/projects/${project.id}/board-notifications`, {
          ...payload,
          requestId
        });
        if (active()) close();
        notice(`画板通知已发送给 ${result.recipients} 位成员`);
      } finally {
        list.inert = false;
        message.readOnly = false;
      }
    }
  );
  const submit = panel.querySelector('button[type=submit]');
  submit.disabled = true;
  list.onchange = () => {
    const checked = list.querySelectorAll('input:checked').length;
    count.textContent = checked ? `收件人（已选 ${checked} 人）` : '收件人（可多选）';
    submit.disabled = !checked;
  };
  list.querySelector('input:enabled')?.focus();
}
