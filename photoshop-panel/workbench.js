const { secureStorage } = require('uxp').storage;
const control = (id) => document.getElementById(id);
const status = (message) => {
  control('status').textContent = message;
};
const sessionKey = 'gameui.workbench.session';
const defaultServer = '192.168.1.128:3211';
let server = '',
  token = '',
  user,
  projects = [];
let loading = false;

function serverAddress(input) {
  const match = /^(?:(https?):\/\/)?(\[[\da-f:]+\]|[a-z\d.-]+)(?::(\d+))?(\/[\w-]+)?\/?$/i.exec(
    input.trim()
  );
  if (!match || (match[3] && (+match[3] < 1 || +match[3] > 65535)))
    throw Error('请输入局域网 IP、IP:端口或完整工作台网址。');
  const [, protocol, host, port, path] = match;
  return `${protocol || 'http'}://${host}${port ? ':' + port : protocol ? '' : ':3211'}${path || ''}`;
}

async function json(route, data) {
  let response;
  try {
    response = await fetch(server + '/api' + route, {
      method: data ? 'POST' : 'GET',
      redirect: 'error',
      credentials: 'omit',
      headers: {
        ...(data && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: 'Bearer ' + token })
      },
      ...(data && { body: JSON.stringify(data) })
    });
  } catch {
    throw Error('连接不到工作台，请检查服务器地址和网络。');
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw Error('该地址没有返回工作台数据，请检查地址和端口。');
  }
  if (!response.ok) {
    if (response.status === 401 && token) await clearSession();
    throw Error(result.error || `工作台请求失败（${response.status}）`);
  }
  return result;
}

function showAccount() {
  control('connection').style.display = user ? 'none' : 'block';
  control('delivery').style.display = user ? 'block' : 'none';
  if (user) control('identity').textContent = `${user.name} · ${server}`;
}
async function clearSession() {
  token = '';
  user = null;
  projects = [];
  showAccount();
  await secureStorage.removeItem(sessionKey);
}
function selectedValue(id) {
  const dropdown = control(id);
  return dropdown.querySelector('sp-menu').children[dropdown.selectedIndex]?.getAttribute('value');
}
function options(id, rows, preferred) {
  const menu = control(id).querySelector('sp-menu');
  while (menu.firstChild) menu.removeChild(menu.firstChild);
  const value = rows.some((row) => row.value === preferred) ? preferred : rows[0]?.value;
  for (const row of rows) {
    const entry = document.createElement('sp-menu-item');
    entry.setAttribute('value', row.value);
    entry.textContent = row.label;
    if (row.value === value) entry.setAttribute('selected', '');
    menu.appendChild(entry);
  }
  if (value !== undefined) control(id).selectedIndex = rows.findIndex((row) => row.value === value);
  control(id).disabled = !rows.length;
}
function projectPreference() {
  return `project:${server}:${user.id}`;
}
function recentServers(connected) {
  let recent = JSON.parse(localStorage.getItem('recentServers') || '[]');
  if (connected) {
    recent = [connected, ...recent.filter((address) => address !== connected)].slice(0, 8);
    localStorage.setItem('recentServers', JSON.stringify(recent));
  }
  options(
    'recent',
    recent.map((address) => ({ value: address, label: address })),
    control('server').value
  );
  control('history').style.display = recent.some(
    (address) => address !== serverAddress(control('server').value)
  )
    ? 'flex'
    : 'none';
}
function rememberAddress() {
  const address = control('server').value.trim();
  try {
    serverAddress(address);
  } catch {
    return;
  }
  localStorage.setItem('server', address);
}
control('server').addEventListener('input', rememberAddress);
control('server').addEventListener('change', rememberAddress);
control('recent').addEventListener('change', () => {
  control('server').value = selectedValue('recent');
  rememberAddress();
});
function writable(file, project) {
  const head = file.releases[0];
  return (
    file.canEdit &&
    (!head ||
      head.confirmed ||
      head.author === user.id ||
      project.role === 'owner' ||
      project.leads.some((lead) => lead.id === user.id))
  );
}
async function loadFiles() {
  options('file', []);
  const project = projects.find((p) => String(p.id) === selectedValue('project'));
  if (!project) {
    return;
  }
  localStorage.setItem(projectPreference(), String(project.id));
  const files = await json(`/projects/${project.id}/documents`);
  options(
    'file',
    [
      { value: 'auto', label: '按当前 PS 文件名匹配' },
      { value: 'new', label: '新增设计文件' },
      ...files
        .filter((f) => writable(f, project))
        .map((f) => ({ value: String(f.id), label: `${f.name} #${f.id}` }))
    ],
    'auto'
  );
}
async function refreshProjects() {
  projects = (await json('/projects')).filter((p) => p.permissions.includes('upload'));
  options(
    'project',
    projects.map((p) => ({ value: String(p.id), label: `${p.name} #${p.id}` })),
    localStorage.getItem(projectPreference())
  );
  await loadFiles();
  status(
    projects.length
      ? '选择项目后，即可发送 PS 图层面板里选中的素材。'
      : '当前账号没有可上传的项目。'
  );
}
function busy(value) {
  for (const id of ['login', 'disconnect', 'reload', 'project', 'file', 'send', 'layers', 'boards'])
    control(id).disabled = value;
  if (!value) {
    control('project').disabled = !projects.length;
    control('file').disabled = control('send').disabled =
      !selectedValue('file') || !projects.length;
  }
}
async function run(action) {
  if (loading) return;
  loading = true;
  busy(true);
  try {
    await action();
  } catch (error) {
    status(error.message);
  } finally {
    loading = false;
    busy(false);
  }
}
async function initialize() {
  control('server').value = localStorage.getItem('server') || defaultServer;
  recentServers();
  control('account').value = localStorage.getItem('account') || '';
  const saved = await secureStorage.getItem(sessionKey).catch(() => null);
  if (!saved?.length) return;
  const stored = JSON.parse(String.fromCharCode(...saved));
  if (serverAddress(control('server').value) !== serverAddress(stored.server)) return;
  server = serverAddress(stored.server);
  token = stored.token;
  user = (await json('/session')).user;
  if (!user) return clearSession();
  showAccount();
  await refreshProjects();
}
control('login').onclick = () =>
  run(async () => {
    server = serverAddress(control('server').value);
    rememberAddress();
    token = '';
    const name = control('account').value.trim();
    const password = control('password').value;
    if (!name || !password) throw Error('请输入工作台账号和密码。');
    const result = await json('/photoshop/login', { name, password });
    token = result.token;
    control('password').value = '';
    await secureStorage.setItem(sessionKey, JSON.stringify({ server, token }));
    recentServers(server);
    localStorage.setItem('account', name);
    user = (await json('/session')).user;
    showAccount();
    await refreshProjects();
  });
control('disconnect').onclick = () =>
  run(async () => {
    // The previous machine may already be offline when its address changes.
    void fetch(server + '/api/logout', {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      headers: { Authorization: 'Bearer ' + token }
    }).catch(() => {});
    await clearSession();
    status('可修改服务器地址或使用其他账号登录。');
  });
control('reload').onclick = () => run(refreshProjects);
control('project').addEventListener('change', () => run(loadFiles));

async function target(name) {
  const project = projects.find((p) => String(p.id) === selectedValue('project'));
  if (!user || !project) throw Error('请先登录并选择目标项目。');
  const selected = selectedValue('file');
  const latest = await json(`/projects/${project.id}/documents`);
  const matches = latest.filter((f) => f.name === name);
  if (selected === 'auto' && matches.length > 1)
    throw Error('有多个同名文件，请在设计文件列表中选择目标。');
  const file = selected === 'auto' ? matches[0] : latest.find((f) => String(f.id) === selected);
  if (!file && !['new', 'auto'].includes(selected))
    throw Error('目标文件已移除，请刷新项目和文件。');
  if (file && !writable(file, project)) throw Error('当前账号不能编辑该文件或其最新草稿。');
  const head = file?.releases[0];
  return {
    pid: project.id,
    body: {
      format: 'plugin',
      name,
      note: 'Photoshop 选区交付',
      ...(file && {
        doc: file.id,
        base: head?.id || 0,
        revision: head?.revision || 0,
        ...(head && !head.confirmed && { editDraft: '1' })
      })
    }
  };
}
async function upload(destination, bytes) {
  const job = await json(`/projects/${destination.pid}/import/jobs`, destination.body);
  const response = await fetch(`${server}/transfer/${job.id}/upload`, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/zip', 'X-Upload-Ticket': job.token },
    body: bytes.buffer
  });
  if (!response.ok) throw Error((await response.json()).error || `上传失败（${response.status}）`);
  return job.id;
}
module.exports = { target, upload, run };
run(initialize);
