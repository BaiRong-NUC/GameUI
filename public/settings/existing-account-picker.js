import { api, el, notice, input, field, select, form } from '../shared/ui.js';
import { roleName } from '../identity/roles.js';

export function existingAccountPicker(base, members, reload) {
  const section = el('details', null, 'account-picker');
  section.append(el('summary', '添加已有账号'));
  const query = input('name', 'search');
  query.required = true;
  query.maxLength = 120;
  const results = el('div', null, 'account-picker-results');
  const message = el('p', '', 'muted');
  message.setAttribute('role', 'status');
  results.append(message);
  const candidate = select([]);
  const role = select(
    Object.entries(roleName).filter(([value]) => value !== 'owner'),
    'viewer'
  );
  role.className = 'project-role-picker';
  form(results, '添加到项目', async () => {
    await api(base + '/members', { uid: Number(candidate.value), role: role.value });
    await reload();
    notice('已添加项目成员');
  })(field('选择账号', candidate), field('分配角色', role));
  const add = results.querySelector('button[type=submit]');
  function showCandidates(matches, placeholder = '请先查找账号', feedback = '') {
    candidate.replaceChildren(
      ...(matches.length
        ? matches.map((user) => new Option(user.name, user.id))
        : [new Option(placeholder, '')])
    );
    candidate.disabled = role.disabled = add.disabled = !matches.length;
    role.value = 'viewer';
    message.textContent = feedback;
    message.hidden = !feedback;
  }
  showCandidates([]);
  let generation = 0;
  query.oninput = () => {
    generation++;
    showCandidates([]);
  };
  form(section, '查找账号', async () => {
    const name = query.value.trim();
    const ticket = ++generation;
    const matches = await api(`${base}/member-candidates?name=${encodeURIComponent(name)}`);
    if (ticket !== generation) return;
    const existing = members.find((member) => member.name === name);
    showCandidates(
      matches,
      '未找到可添加的账号',
      existing ? `“${name}”已在本项目，可在成员列表中查看或修改角色。` : ''
    );
  })(field('账号名称或前缀', query));
  section.append(results);
  return section;
}
