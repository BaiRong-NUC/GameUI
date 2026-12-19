const { storage, host } = require('uxp');
const { secureStorage } = storage;
const control = (id) => document.getElementById(id);
const status = (message) => {
  control('status').textContent = message;
};
const sessionKey = 'gameui.workbench.session';
const defaultServer = '192.168.1.128:3211';
const psVersion = host?.version || require('photoshop').app?.version;
const hasXHR = typeof XMLHttpRequest === 'function';
const preferXHR = hasXHR && (/^24(?:\.|$)/.test(psVersion) || typeof fetch !== 'function');
let useXHR = preferXHR;
let server = '',
  token = '',
  user,
  projects = [],
  selectedProjectId;
let loading = false,
  refreshing = false,
  pendingSaves = 0,
  generation = 0;
let folders = [],
  files = [],
  groupId,
  picker,
  candidate,
  renderedOptions;
const unsavedLocations = new Map();
let displayedDocument, displayedDocumentId;
let watchKey,
  stopSync,
  pendingChange = false,
  invalidDestination = false;
let observedDocumentId,
  documentWasSaved,
  lastDetectedSave = 0;
function activeDocumentKey() {
  const app = require('photoshop').app;
  const doc = app?.documents?.length ? app.activeDocument : null;
  if (!doc || !user) return '';
  try {
    if (doc.path) return JSON.stringify([server, user.id, String(doc.path), doc.name]);
  } catch {
    /* Unsaved documents have no filesystem path. */
  }
  return `session:${server}:${user.id}:${doc.id}`;
}
function savedLocation(key) {
  if (!key) return null;
  if (key.startsWith('session:')) return unsavedLocations.get(key);
  try {
    return JSON.parse(localStorage.getItem('destination:' + key));
  } catch {
    return null;
  }
}
function rememberLocation() {
  if (!displayedDocument || displayedDocument !== activeDocumentKey()) return;
  const location = { project: selectedProjectId, group: groupId };
  if (displayedDocument.startsWith('session:')) unsavedLocations.set(displayedDocument, location);
  else localStorage.setItem('destination:' + displayedDocument, JSON.stringify(location));
}

for (const control of document.querySelectorAll('.panel-action')) {
  control.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (!control.disabled) control.click();
  });
  control.addEventListener(
    'click',
    (event) => {
      if (control.disabled) event.stopImmediatePropagation();
    },
    true
  );
}
function serverAddress(input) {
  const match = /^(?:(https?):\/\/)?(\[[\da-f:]+\]|[a-z\d.-]+)(?::(\d+))?(\/[\w-]+)?\/?$/i.exec(
    input.trim()
  );
  if (!match || (match[3] && (+match[3] < 1 || +match[3] > 65535)))
    throw Error('请输入局域网 IP、IP:端口或完整工作台网址。');
  const [, protocol, host, port, path] = match;
  return `${protocol || 'http'}://${host}${port ? ':' + port : protocol ? '' : ':3211'}${path || ''}`;
}

// PS 2023 的 UXP 提供原生 XHR。兼容旧版缺少 readyState 常量和 upload 进度事件的情况。
function xhrRequest(url, { method, headers, body, signal }, timeout) {
  const xhr = new XMLHttpRequest();
  const abort = () => xhr.abort();
  return new Promise((resolve, reject) => {
    xhr.open(method, url);
    xhr.withCredentials = false;
    if (timeout) xhr.timeout = timeout;
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.onload = () => {
      if (!xhr.status) return reject(Error('Network request failed'));
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        url: xhr.responseURL,
        json: async () => JSON.parse(xhr.responseText)
      });
    };
    xhr.onerror = (event) => reject(Error(event?.message || 'Network request failed'));
    xhr.ontimeout = () => reject(Error('ETIMEDOUT'));
    xhr.onabort = () => reject(Error('AbortError'));
    if (signal?.aborted) return reject(Error('AbortError'));
    signal?.addEventListener('abort', abort);
    if (body === undefined) xhr.send();
    else xhr.send(body);
  }).finally(() => signal?.removeEventListener('abort', abort));
}

async function request(url, options, viaXHR = useXHR, timeout = 0) {
  if (viaXHR) return xhrRequest(url, options, timeout);
  return fetch(url, { redirect: 'error', credentials: 'omit', ...options });
}

function connectionReason(error) {
  const reason = String(error?.message || error);
  if (/permission|not permitted|not allowed|denied|manifest/i.test(reason))
    return '联网权限被拒绝，请检查插件权限和 Photoshop 出站规则';
  if (/timeout|timed out|ETIMEDOUT/i.test(reason)) return '连接超时';
  if (/certificate|SSL|TLS/i.test(reason)) return 'HTTPS 证书或协议错误';
  if (/refused|ECONNREFUSED/i.test(reason)) return '连接被拒绝，请检查端口';
  if (/DNS|ENOTFOUND|resolve host/i.test(reason)) return '无法解析服务器域名';
  return '网络请求失败';
}

async function probe(url, viaXHR) {
  const timeout = 8000;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  try {
    const options = { method: 'GET', headers: {}, cache: 'no-store' };
    if (controller) options.signal = controller.signal;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(Error('ETIMEDOUT'));
        controller?.abort();
      }, timeout);
    });
    const response = await Promise.race([request(url, options, viaXHR, timeout), deadline]);
    const session =
      response.ok && (await Promise.race([response.json().catch(() => null), deadline]));
    return { response, session };
  } finally {
    clearTimeout(timer);
  }
}

function normalizedEndpoint(url) {
  // XHR 的 responseURL 会将域名改为小写，并省略默认端口。
  return url.replace(/^https?:\/\/[^/]+/i, (origin) => {
    const lower = origin.toLowerCase();
    return lower.replace(lower.startsWith('https:') ? /:443$/ : /:80$/, '');
  });
}

// 只用匿名 GET 选择网络接口，登录、建项目和上传等写请求始终只发送一次。
async function checkConnection(address) {
  status(`正在连接 ${address}…`);
  const url = address + '/api/session';
  const methods = hasXHR && typeof fetch === 'function' ? [preferXHR, !preferXHR] : [preferXHR];
  const failures = [];
  for (const viaXHR of methods) {
    let response, session;
    try {
      ({ response, session } = await probe(url, viaXHR));
    } catch (error) {
      failures.push(`${viaXHR ? 'XHR' : 'fetch'} ${connectionReason(error)}`);
      continue;
    }
    if (!response.ok) throw Error(`${address} 返回 HTTP ${response.status}，请核对工作台地址。`);
    if (
      response.redirected ||
      (response.url && normalizedEndpoint(response.url) !== normalizedEndpoint(url))
    )
      throw Error('服务器返回了重定向，请填写工作台最终访问地址。');
    if (typeof session?.setup !== 'boolean' || !('user' in session))
      throw Error(`${address} 未返回 GameUI 工作台数据。`);
    if (session.setup) throw Error('已连接，请先在网页上建立工作台。');
    return viaXHR;
  }
  const source = psVersion ? `PS ${psVersion}` : 'Photoshop';
  throw Error(
    `${source} 无法连接 ${address}。${failures.join('，')}。若本机浏览器能打开工作台，请检查 Photoshop 出站规则和系统代理。`
  );
}

async function json(route, data, method = data ? 'POST' : 'GET', signal) {
  const requestToken = token;
  let response;
  try {
    response = await request(server + '/api' + route, {
      method,
      ...(signal && { signal }),
      ...(method === 'GET' && { cache: 'no-store' }),
      headers: {
        ...(data && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: 'Bearer ' + token })
      },
      ...(data && { body: JSON.stringify(data) })
    });
  } catch (error) {
    const stage = route === '/photoshop/login' ? '登录请求' : '工作台请求';
    throw Error(`${stage}失败（${useXHR ? 'XHR' : 'fetch'}）。${connectionReason(error)}。`);
  }
  if (!response.ok) {
    if (response.status === 401 && requestToken && requestToken === token) await clearSession();
    const result = await response.json().catch(() => null);
    const error = Error(result?.error || `工作台请求失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  try {
    return await response.json();
  } catch {
    throw Error('该地址没有返回工作台数据，请检查地址和端口。');
  }
}

function showAccount() {
  control('connection').style.display = user ? 'none' : 'flex';
  control('delivery').style.display = user ? 'flex' : 'none';
  control('account-settings').style.display = user ? 'block' : 'none';
  control('signed-out-hint').style.display = user ? 'none' : 'block';
  control('team-name').textContent = user ? `${user.name}的工作台` : 'GameUI 工作台';
  const initial = Array.from(user?.name?.trim() || 'G')[0];
  control('avatar-initial').textContent = initial;
  control('avatar-initial').classList.toggle('descender', /^[gjpqy]$/.test(initial));
  if (user) {
    control('identity').textContent = user.name;
    control('server-address').textContent = server;
    control('server-address').title = server;
  }
}
async function clearSession() {
  stopSync?.();
  watchKey = undefined;
  pendingChange = invalidDestination = false;
  stopWatchingImport();
  control('panel-scroll').removeAttribute('data-upload-feedback');
  token = '';
  displayedDocument = undefined;
  displayedDocumentId = undefined;
  pendingSaves = 0;
  observedDocumentId = undefined;
  documentWasSaved = undefined;
  lastDetectedSave = 0;
  user = null;
  projects = [];
  selectedProjectId = undefined;
  closePicker();
  control('upload-feedback').style.display = 'none';
  control('panel-scroll').style.display = 'flex';
  clearFolders();
  showAccount();
  await secureStorage.removeItem(sessionKey);
}
function formPicker(id, onSelect) {
  const trigger = control(id),
    list = control(`${id}-list`);
  const label = trigger.querySelector('.choice-value');
  let rows = [],
    selected;
  function close() {
    list.style.display = 'none';
    trigger.setAttribute('aria-expanded', 'false');
  }
  function select(row) {
    selected = row?.value;
    label.textContent = row?.label || '';
    Array.from(list.children).forEach((node, i) =>
      node.setAttribute('aria-selected', String(rows[i].value === selected))
    );
  }
  function open() {
    if (trigger.disabled || !rows.length) return;
    list.style.display = 'block';
    trigger.setAttribute('aria-expanded', 'true');
    list.querySelector('[aria-selected="true"]').focus();
  }
  trigger.onclick = () => (list.style.display === 'none' ? open() : close());
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open();
    }
  });
  list.addEventListener('keydown', (event) => {
    const entries = Array.from(list.children),
      i = entries.indexOf(event.target);
    if (i < 0) return;
    switch (event.key) {
      case 'ArrowUp':
        entries[Math.max(0, i - 1)].focus();
        break;
      case 'ArrowDown':
        entries[Math.min(entries.length - 1, i + 1)].focus();
        break;
      case 'Home':
        entries[0].focus();
        break;
      case 'End':
        entries[entries.length - 1].focus();
        break;
      case 'Enter':
      case ' ':
        entries[i].click();
        break;
      case 'Escape':
        close();
        trigger.focus();
        break;
      case 'Tab':
        close();
        trigger.focus();
        return;
      default:
        return;
    }
    event.preventDefault();
  });
  document.addEventListener(
    'click',
    (event) => {
      if (list.style.display !== 'none' && !trigger.parentNode.contains(event.target)) close();
    },
    true
  );
  return {
    get value() {
      return selected;
    },
    close,
    setOptions(next, preferred) {
      const row = next.find((r) => r.value === preferred) || next[0];
      if (
        next.length !== rows.length ||
        next.some((r, i) => r.value !== rows[i].value || r.label !== rows[i].label)
      ) {
        close();
        rows = next;
        while (list.firstChild) list.removeChild(list.firstChild);
        for (const item of rows) {
          const entry = document.createElement('div');
          entry.className = 'choice-item';
          entry.setAttribute('role', 'option');
          entry.setAttribute('tabindex', '-1');
          entry.textContent = entry.title = item.label;
          entry.onclick = () => {
            if (trigger.disabled) return;
            select(item);
            close();
            trigger.focus();
            onSelect(item.value);
          };
          list.appendChild(entry);
        }
      }
      select(row);
      trigger.disabled = !rows.length;
      trigger.setAttribute('aria-disabled', String(trigger.disabled));
    }
  };
}
const recentPicker = formPicker('recent', (address) => {
  control('server').value = address;
  rememberAddress();
});
function projectPreference() {
  return `project:${server}:${user.id}`;
}
function recentServers(connected) {
  let recent = JSON.parse(localStorage.getItem('recentServers') || '[]');
  if (connected) {
    recent = [connected, ...recent.filter((address) => address !== connected)].slice(0, 8);
    localStorage.setItem('recentServers', JSON.stringify(recent));
  }
  recentPicker.setOptions(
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
function groupFiles(rows) {
  const id = Number(groupId) || null;
  return rows.filter((f) => f.groupId === id && (id !== null || f.creatorId === user.id));
}
function clearFolders() {
  folders = [];
  files = [];
  groupId = undefined;
  control('folder-label').textContent = '未分组';
}
function showFiles(project, groups, preferredGroup) {
  localStorage.setItem(projectPreference(), String(project.id));
  folders = groups.filter((g) => g.creatorId === user.id);
  const selected = folders.find((g) => String(g.id) === preferredGroup);
  groupId = String(selected?.id ?? 0);
  control('folder-label').textContent = selected?.path || selected?.name || '未分组';
}
async function refreshProjects(silent = false) {
  const stamp = generation;
  const key = activeDocumentKey();
  const ps = require('photoshop').app;
  const docId = ps?.documents?.length ? ps.activeDocument.id : undefined;
  const switched = key !== displayedDocument;
  const saved = switched && savedLocation(key);
  const next = (await json('/projects')).filter((p) => p.permissions.includes('upload'));
  if (stamp !== generation || !user) return;
  const prior = selectedProjectId;
  const priorGroup = groupId;
  const wanted = saved?.project || prior || localStorage.getItem(projectPreference());
  const project = next.find((p) => String(p.id) === wanted) || next[0];
  const [groups, documents] = project
    ? await Promise.all([
        json(`/projects/${project.id}/groups`),
        json(`/projects/${project.id}/documents`)
      ])
    : [[], []];
  if (stamp !== generation || !user) return;
  if (key !== activeDocumentKey()) return;
  if (picker && (switched || (picker === 'group' && prior !== String(project?.id)))) closePicker();
  const sameDocument = docId !== undefined && docId === displayedDocumentId;
  displayedDocument = key;
  displayedDocumentId = docId;
  projects = next;
  files = documents;
  showProject(project);
  if (project) {
    const same = prior === String(project.id);
    showFiles(
      project,
      groups,
      switched && saved
        ? saved.project === String(project.id)
          ? saved.group
          : undefined
        : same && (!switched || sameDocument)
          ? groupId
          : undefined
    );
    if ((switched && (saved || sameDocument)) || (!switched && (priorGroup !== groupId || !same)))
      rememberLocation();
  } else {
    clearFolders();
  }
  if (switched) invalidDestination = false;
  if (
    (prior && !switched && (prior !== selectedProjectId || priorGroup !== groupId)) ||
    (switched && saved && (saved.project !== selectedProjectId || saved.group !== groupId))
  ) {
    invalidDestination = true;
    status('上传位置已变更，请重新选择项目或分组。');
  }
  if (picker) {
    if (candidate !== undefined && !pickerRows().some((r) => r.id === candidate)) {
      candidate = undefined;
      control('picker-error').textContent = '所选位置已变更，请重新选择。';
    }
    renderPicker();
  }
  if (!silent || !project) status(project ? '' : '当前账号没有可上传的项目。');
  startSync();
  return true;
}
function startSync() {
  const key = JSON.stringify([server, token, selectedProjectId]);
  if (key === watchKey) return;
  stopSync?.();
  watchKey = key;
  const pid = selectedProjectId || '';
  const reconcile = async () => {
    pendingChange = true;
    await autoRefresh();
  };
  stopSync = require('./workspace-watch.js')(
    (since, signal) => json(`/changes?project=${pid}&since=${since}`, undefined, 'GET', signal),
    reconcile,
    () => user && reconcile()
  );
}
async function autoRefresh() {
  if (refreshing || loading || !user || (document.hidden === true && !pendingSaves)) return;
  const fromSave = pendingSaves > 0;
  const fromChange = pendingChange;
  pendingChange = false;
  if (fromSave) pendingSaves--;
  const stamp = generation;
  refreshing = true;
  try {
    if (!(await refreshProjects(true)) && fromChange && user) pendingChange = true;
    if (!loading) busy(false);
  } catch {
    if (fromChange && user) {
      setTimeout(() => {
        if (user) {
          pendingChange = true;
          void autoRefresh();
        }
      }, 3000);
    }
  } finally {
    refreshing = false;
    if (fromSave && stamp !== generation && user) pendingSaves++;
    if (pendingSaves || pendingChange) void autoRefresh();
  }
}
function busy(value) {
  if (value) {
    recentPicker.close();
  }
  for (const id of ['server', 'account', 'password']) control(id).disabled = value;
  for (const id of [
    'login',
    'test-connection',
    'disconnect',
    'project',
    'folder-toggle',
    'picker-confirm',
    'create-confirm'
  ]) {
    const node = control(id);
    node.disabled = value || (id === 'folder-toggle' && !groupId);
    node.setAttribute('aria-disabled', String(node.disabled));
  }
}
function canUpload() {
  return !!(user && selectedProjectId && groupId && !loading);
}
async function run(action) {
  if (loading) return;
  generation++;
  loading = true;
  busy(true);
  try {
    await action();
  } catch (error) {
    status(error.message);
  } finally {
    loading = false;
    busy(false);
    if (pendingSaves || pendingChange) void autoRefresh();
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
  useXHR = hasXHR && (stored.useXHR ?? preferXHR);
  token = stored.token;
  user = (await json('/session')).user;
  if (!user) return clearSession();
  showAccount();
  await refreshProjects();
}
control('test-connection').onclick = () =>
  run(async () => {
    const address = serverAddress(control('server').value);
    const viaXHR = await checkConnection(address);
    status(`已连接 ${address}（${viaXHR ? 'XHR' : 'fetch'}）。`);
  });
control('login').onclick = () =>
  run(async () => {
    const address = serverAddress(control('server').value);
    const name = control('account').value.trim();
    const password = control('password').value;
    if (!name || !password) throw Error('请输入工作台账号和密码。');
    const viaXHR = await checkConnection(address);
    if (address !== serverAddress(control('server').value))
      throw Error('服务器已变更，请重新登录。');
    server = address;
    useXHR = viaXHR;
    rememberAddress();
    token = '';
    status('正在登录工作台…');
    const result = await json('/photoshop/login', { name, password });
    token = result.token;
    control('password').value = '';
    await secureStorage.setItem(sessionKey, JSON.stringify({ server, token, useXHR }));
    recentServers(server);
    localStorage.setItem('account', name);
    user = (await json('/session')).user;
    showAccount();
    await refreshProjects();
  });
control('disconnect').onclick = () =>
  run(async () => {
    // The previous machine may already be offline when its address changes.
    void request(server + '/api/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token }
    }).catch(() => {});
    await clearSession();
    status('可修改服务器地址或使用其他账号登录。');
  });
function showProject(project) {
  selectedProjectId = project && String(project.id);
  control('project-label').textContent = project ? projectLabel(project) : '请选择';
}
function projectLabel(project) {
  return projects.some((p) => p.id !== project.id && p.name === project.name)
    ? `${project.name} · #${project.id}`
    : project.name;
}
function pickerRows() {
  if (picker === 'project')
    return projects.map((p) => ({
      id: String(p.id),
      label: projectLabel(p),
      title: `${p.name} #${p.id}`
    }));
  return [
    { id: '0', label: '未分组' },
    ...folders.map((g) => ({
      id: String(g.id),
      label: g.path || g.name,
      title: `${g.path || g.name} · ${files.filter((f) => f.groupId === g.id).length} 个文件`
    }))
  ];
}
function renderPicker() {
  const list = control('picker-results');
  const query = control('picker-search').value.trim().toLowerCase();
  const rows = pickerRows().filter((r) => (r.title || r.label).toLowerCase().includes(query));
  // Leave keyboard focus and scroll position alone when a poll returns the same choices.
  const signature = JSON.stringify([candidate, rows]);
  if (signature === renderedOptions) return;
  renderedOptions = signature;
  while (list.firstChild) list.removeChild(list.firstChild);
  for (const row of rows) {
    const node = document.createElement('div');
    node.className = 'picker-option';
    node.setAttribute('role', 'option');
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-selected', String(row.id === candidate));
    node.title = row.title || row.label;
    const icon = document.createElement('img');
    icon.className = 'picker-folder';
    icon.setAttribute('src', 'icons/picker-folder.png');
    icon.setAttribute('alt', '');
    const name = document.createElement('span');
    name.textContent = row.label;
    node.appendChild(icon);
    node.appendChild(name);
    node.onclick = () => {
      if (loading) return;
      candidate = row.id;
      control('picker-error').textContent = '';
      renderedOptions = JSON.stringify([candidate, rows]);
      for (const entry of list.children)
        entry.setAttribute('aria-selected', String(node === entry));
    };
    node.onkeydown = (e) => {
      if (['Enter', ' '].includes(e.key)) {
        e.preventDefault();
        node.click();
      }
    };
    list.appendChild(node);
  }
  list.style.display = rows.length ? 'block' : 'none';
  control('picker-empty').style.display = rows.length ? 'none' : 'flex';
}
function closePicker() {
  const previous = picker;
  picker = undefined;
  control('create-overlay').style.display = 'none';
  control('destination-page').style.display = 'none';
  if (previous) {
    control('panel-scroll').style.display = 'flex';
    const trigger = control(previous === 'project' ? 'project' : 'folder-toggle');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.focus();
    if (pendingSaves) void autoRefresh();
  }
}
function openPicker(kind) {
  if (loading || !user) return;
  return run(async () => {
    const prior = selectedProjectId;
    if (!(await refreshProjects(true))) return;
    if (!user || (kind === 'group' && (!groupId || selectedProjectId !== prior))) return;
    displayPicker(kind);
  });
}
function displayPicker(kind) {
  picker = kind;
  renderedOptions = undefined;
  const project = kind === 'project';
  candidate = project ? selectedProjectId : groupId;
  control(project ? 'project' : 'folder-toggle').setAttribute('aria-expanded', 'true');
  control('picker-add-label').textContent = project ? '新建项目' : '新建分组';
  control('picker-add').style.display = !project || user.admin ? 'flex' : 'none';
  control('picker-search').value = '';
  control('picker-search').style.display = 'none';
  control('picker-error').textContent = '';
  control('panel-scroll').style.display = 'none';
  control('destination-page').style.display = 'flex';
  renderPicker();
  control('picker-back').focus();
}
control('project').onclick = () => openPicker('project');
control('folder-toggle').onclick = () => openPicker('group');
control('picker-back').onclick = control('picker-cancel').onclick = () => {
  if (!loading) closePicker();
};
control('picker-confirm').onclick = () =>
  run(async () => {
    try {
      const requested = candidate;
      if (!(await refreshProjects(true))) return;
      if (!picker) return;
      if (candidate === undefined || requested !== candidate) {
        control('picker-error').textContent = '所选位置已变更，请重新选择。';
        return;
      }
      if (picker === 'project') {
        const project = projects.find((p) => String(p.id) === candidate);
        if (!project) return;
        if (candidate !== selectedProjectId) {
          const [groups, documents] = await Promise.all([
            json(`/projects/${project.id}/groups`),
            json(`/projects/${project.id}/documents`)
          ]);
          if (displayedDocument !== activeDocumentKey()) {
            closePicker();
            await refreshProjects(true);
            return;
          }
          files = documents;
          showProject(project);
          showFiles(project, groups);
        }
      } else if (picker === 'group') {
        showFiles(
          projects.find((p) => String(p.id) === selectedProjectId),
          folders,
          candidate
        );
      }
      rememberLocation();
      invalidDestination = false;
      status('');
      startSync();
      closePicker();
    } catch (error) {
      control('picker-error').textContent = error.message;
    }
  });
control('picker-search-toggle').onclick = () => {
  const input = control('picker-search');
  const open = input.style.display === 'none';
  input.style.display = open ? 'block' : 'none';
  if (open) input.focus();
  else {
    input.value = '';
    renderPicker();
  }
};
control('picker-search').addEventListener('input', renderPicker);
control('picker-add').onclick = () => {
  if (loading) return;
  const title = control('picker-add-label').textContent;
  control('create-title').textContent = title;
  const name = control('create-name');
  name.placeholder = title + '名称';
  name.value = '';
  control('create-error').textContent = '';
  control('create-overlay').style.display = 'flex';
  name.focus();
};
function closeCreator() {
  control('create-overlay').style.display = 'none';
  control('picker-add').focus();
}
control('create-close').onclick = control('create-cancel').onclick = () => {
  if (!loading) closeCreator();
};
control('create-confirm').onclick = () =>
  run(async () => {
    const name = control('create-name').value.trim();
    try {
      if (!name) throw Error('请输入名称');
      let created;
      if (picker === 'project') {
        created = await json('/projects', { name });
        projects = [...projects, { ...created, name, role: 'owner', leads: [] }];
      } else {
        const route = `/projects/${selectedProjectId}/groups`;
        created = await json(route, { name });
        folders = [...folders, created];
      }
      candidate = String(created.id);
      control('picker-search').value = '';
      closeCreator();
      renderPicker();
    } catch (error) {
      control('create-error').textContent = error.message;
    }
  });
control('create-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) control('create-confirm').click();
});
document.addEventListener('keydown', (e) => {
  if (picker && e.key === 'Tab' && control('create-overlay').style.display === 'flex') {
    const controls = ['create-close', 'create-name', 'create-cancel', 'create-confirm'].map(
      control
    );
    if (e.shiftKey && e.target === controls[0]) {
      e.preventDefault();
      controls[3].focus();
    } else if (!e.shiftKey && e.target === controls[3]) {
      e.preventDefault();
      controls[0].focus();
    }
  }
  if (e.key !== 'Escape' || loading || !picker) return;
  if (control('create-overlay').style.display !== 'none') closeCreator();
  else closePicker();
});

async function uploadLocation(refresh = true) {
  const prior = selectedProjectId,
    priorGroup = groupId,
    key = activeDocumentKey();
  if (refresh) {
    const sameDocument = key === displayedDocument;
    if (!(await refreshProjects(true))) throw Error('上传位置已变更，请重新核对。');
    if (key !== activeDocumentKey()) throw Error('当前设计稿已切换，请重新发送。');
    if (sameDocument && (prior !== selectedProjectId || priorGroup !== groupId))
      throw Error('上传位置已变更，请重新选择项目和分组后上传。');
  }
  if (invalidDestination) throw Error('上传位置已变更，请重新选择项目或分组后上传。');
  if (displayedDocument !== activeDocumentKey()) throw Error('当前设计稿已切换，请重新发送。');
  const project = projects.find((p) => String(p.id) === selectedProjectId);
  if (!user || !project) throw Error('请先登录并选择目标项目。');
  if (!groupId) throw Error('请选择目标分组。');
  return project;
}

async function boardTargets(sourceId, parts) {
  const project = await uploadLocation();
  const location = { pid: project.id, groupId: Number(groupId) || undefined, server, uid: user.id };
  const matches = await json(`/projects/${project.id}/photoshop/targets`, {
    sourceId,
    groupId: location.groupId,
    boards: parts.map((part) => ({ layerKey: part.layerKey, name: part.name }))
  });
  return { location, matches };
}

function checkLocation(location, project) {
  if (
    location.pid !== project.id ||
    location.groupId !== (Number(groupId) || undefined) ||
    location.server !== server ||
    location.uid !== user?.id
  )
    throw Error('上传位置已变更，请重新选择项目和分组。');
}

async function boardRemovals(location, inventory, confirmation) {
  checkLocation(location, await uploadLocation(false));
  return json(`/projects/${location.pid}/photoshop/removals`, {
    ...inventory,
    groupId: location.groupId,
    ...confirmation
  });
}

async function target(name, refresh = true, identity) {
  const project = await uploadLocation(refresh);
  if (identity) checkLocation(identity.location, project);
  const documentName = name.trim();
  const latest = groupFiles(files);
  const matches = identity
    ? latest.filter((f) => f.id === identity.doc)
    : latest.filter((f) => f.name.toLowerCase() === documentName.toLowerCase());
  if (matches.length > 1)
    throw Error(`分组内有多个「${documentName}」，请在工作台区分名称后重试。`);
  const file = matches[0];
  if (identity?.doc && !file) throw Error('关联的画板已移动，请重新选择上传位置。');
  if (file && !writable(file, project)) throw Error('当前账号不能编辑该文件或其最新草稿。');
  const head = file?.releases[0];
  return {
    pid: project.id,
    body: {
      format: 'plugin',
      name: file?.name || documentName,
      ...((!file || identity) && { documentName }),
      ...(identity && {
        sourceId: identity.sourceId,
        layerKey: identity.layerKey,
        targetBoard: identity.targetBoard,
        newBoard: !file
      }),
      ...(Number(groupId) && { groupId: Number(groupId) }),
      ...(file && {
        doc: file.id,
        base: head?.id || 0,
        revision: head?.revision || 0,
        ...(head && !head.confirmed && { editDraft: '1' })
      })
    }
  };
}

const interruptedUpload = '上传中断，请检查与工作台的连接后重新上传。';
const stalledUpload = '上传中断，连续 120 秒没有传输进度，请检查网络后重新上传。';

// Some UXP hosts buffer progress events. The receiver can still be getting
// bytes while the panel's progress bar is stationary, even for several minutes.
async function waitForUpload(jobId, transfer, cancel, report) {
  let active = true;
  let timer;
  const failure = new Promise((_, reject) => {
    async function poll() {
      try {
        const jobs = await json('/import-jobs');
        if (!active) return;
        const current = jobs.find((entry) => entry.id === jobId);
        if (current?.phase === 'error') {
          active = false;
          reject(Error(current.error || interruptedUpload));
          cancel();
        } else if (current?.phase === 'uploading') {
          report?.(current);
        }
      } catch (error) {
        // Older workbenches restrict status queries but still accept uploads.
        if (error.status === 403) active = false;
      } finally {
        if (active) timer = setTimeout(poll, report ? 1000 : 120000);
      }
    }
    timer = setTimeout(poll, report ? 750 : 120000);
  });
  try {
    return await Promise.race([transfer, failure]);
  } finally {
    active = false;
    clearTimeout(timer);
  }
}

async function upload(destination, bytes, onProgress, reuseImages) {
  const job = await json(`/projects/${destination.pid}/import/jobs`, {
    ...destination.body,
    reuseImages
  });
  let delta;
  if (job.reuse?.length) {
    try {
      delta = require('./delta.js').deltaUpload(bytes, job.reuse);
    } catch (error) {
      console.warn('改为上传完整交付包', error);
    }
  }
  const contentType = delta ? 'application/vnd.gameui.zip-delta' : 'application/zip';
  if (delta) {
    bytes = delta.body;
    onProgress?.(0, delta.reused);
  }
  const url = `${server}/transfer/${job.id}/upload`;
  const xhr = onProgress && hasXHR && (!preferXHR || useXHR) && new XMLHttpRequest();
  if (xhr && xhr.upload) {
    let timer;
    const transfer = new Promise((resolve, reject) => {
      xhr.open('POST', url);
      xhr.withCredentials = false;
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.setRequestHeader('X-Upload-Ticket', job.token);
      let loaded = 0;
      const samples = [{ time: Date.now(), bytes: 0 }];
      const tick = () => {
        const now = Date.now();
        while (samples.length > 1 && samples[1].time <= now - 2000) samples.shift();
        const elapsed = now - samples[0].time;
        const speed = elapsed >= 250 ? ((loaded - samples[0].bytes) * 1000) / elapsed : undefined;
        if (now - samples[samples.length - 1].time >= 250)
          samples.push({ time: now, bytes: loaded });
        onProgress(loaded / bytes.byteLength, delta?.reused, speed);
      };
      timer = setInterval(tick, 500);
      xhr.upload.onprogress = (event) => {
        loaded = Math.min(event.loaded, bytes.byteLength);
        tick();
      };
      xhr.upload.onload = () => {
        clearInterval(timer);
        onProgress(1, delta?.reused);
      };
      xhr.onload = () => {
        if (xhr.status === 202) return resolve();
        if (xhr.status === 408) return reject(Error(stalledUpload));
        let message;
        try {
          message = JSON.parse(xhr.responseText).error;
        } catch {
          /* Non-JSON response. */
        }
        reject(Error(message || `上传失败（${xhr.status}）`));
      };
      xhr.onerror = xhr.ontimeout = () => reject(Error(interruptedUpload));
      xhr.onabort = () => reject(Error('上传已取消。'));
      xhr.send(bytes.buffer);
    });
    try {
      await waitForUpload(job.id, transfer, () => xhr.abort());
    } finally {
      clearInterval(timer);
    }
    return job.id;
  }
  // 没有上传进度事件时，沿用登录时选定的接口，从接收端读取传输速度。
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const transfer = request(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType, 'X-Upload-Ticket': job.token },
    ...(controller && { signal: controller.signal }),
    body: bytes.buffer
  }).catch(() => {
    throw Error(interruptedUpload);
  });
  const response = await waitForUpload(
    job.id,
    transfer,
    () => controller?.abort(),
    (current) => onProgress?.(current.progress / 100, delta?.reused, current.bytesPerSecond)
  );
  if (response.status === 408) throw Error(stalledUpload);
  if (response.status !== 202) {
    const result = await response.json().catch(() => null);
    throw Error(result?.error || `工作台未确认接收（${response.status}）`);
  }
  return job.id;
}

let importWatch;
function stopWatchingImport() {
  if (importWatch) {
    clearTimeout(importWatch.timer);
    for (const item of importWatch.jobs.values()) item.onStop?.();
  }
  importWatch = null;
}

function watchImport(id, onJob, onStop) {
  const entry = { onJob, onStop, misses: 0 };
  if (importWatch) {
    importWatch.jobs.set(id, entry);
    return;
  }
  const watch = { jobs: new Map([[id, entry]]) };
  importWatch = watch;
  async function poll() {
    const pending = Array.from(watch.jobs);
    let rows;
    try {
      rows = await json('/import-jobs');
    } catch (error) {
      if (importWatch !== watch) return;
      const denied = error.status === 403;
      for (const item of watch.jobs.values())
        item.onJob({ phase: denied ? 'forbidden' : 'reconnecting' });
      if (denied) return stopWatchingImport();
      watch.timer = setTimeout(poll, 3000);
      return;
    }
    if (importWatch !== watch) return;
    const jobs = new Map(rows.map((job) => [job.id, job]));
    for (const [jobId, item] of pending) {
      const job = jobs.get(jobId);
      if (job) {
        item.misses = 0;
        item.onJob(job);
        if (job.phase === 'done' || job.phase === 'error') watch.jobs.delete(jobId);
      } else if (++item.misses >= 3) {
        item.onJob({ phase: 'unavailable' });
        watch.jobs.delete(jobId);
      }
    }
    if (!watch.jobs.size) return stopWatchingImport();
    watch.timer = setTimeout(poll, 750);
  }
  void poll();
}

async function viewDesign(part) {
  const { id, doc } = part.job.result;
  const error = await require('uxp').shell.openExternal(
    `${server}/?project=${part.destination.pid}&doc=${doc}&version=${id}`
  );
  if (error) throw Error(error);
}
function notifyMembers(parts) {
  return json(`/projects/${parts[0].destination.pid}/design-updates`, {
    jobs: parts.map((part) => part.jobId)
  });
}
module.exports = {
  boardTargets,
  boardRemovals,
  target,
  upload,
  run,
  canUpload,
  watchImport,
  stopWatchingImport,
  viewDesign,
  notifyMembers
};
run(initialize);
function refreshAfterSave() {
  pendingSaves++;
  void autoRefresh();
}
const photoshop = require('photoshop');
photoshop.action?.addNotificationListener(['save'], (_event, info) => {
  if (!user || info?.copy) return;
  const stage = info?.saveStage?._value;
  if (stage === 'saveBegin') lastDetectedSave = 0;
  if (stage && stage !== 'saveSucceeded') return;
  const id = info?.documentID ?? photoshop.app.activeDocument?.id;
  const alreadyDetected = id === observedDocumentId && Date.now() - lastDetectedSave < 1000;
  observedDocumentId = id;
  documentWasSaved = true;
  lastDetectedSave = 0;
  if (!alreadyDetected) refreshAfterSave();
});
document.addEventListener('visibilitychange', autoRefresh);

setInterval(() => {
  if (!user) return;
  const doc = photoshop.app.documents?.length ? photoshop.app.activeDocument : null;
  // Some Photoshop saves suppress action notifications. Read the active document's dirty flag locally.
  const saved = doc?.saved;
  const sameDocument = doc && doc.id === observedDocumentId;
  const detected = sameDocument && documentWasSaved === false && saved === true;
  if (!sameDocument || !saved) lastDetectedSave = 0;
  observedDocumentId = doc?.id;
  documentWasSaved = saved;
  if (detected) {
    lastDetectedSave = Date.now();
    refreshAfterSave();
  } else if (displayedDocument !== activeDocumentKey()) void autoRefresh();
}, 750);
