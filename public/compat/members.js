import { api, modal } from '../shared/ui.js';
import { memberList } from '../settings/roster.js';

export async function members(pid) {
  const data = await api(`/projects/${pid}/members`);
  modal('项目成员管理').append(memberList(pid, data, () => members(pid)));
}
