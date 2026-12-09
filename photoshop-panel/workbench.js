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
  projects = [],
  selectedProjectId,
  files = [];
let loading = false,
  refreshing = false,
  generation = 0;
let folders = [],
  groupId,
  highlightedGroup,
  treeProject,
  treeSignature,
  folderAction;
const folded = new Set();
const unsavedLocations = new Map();
let displayedDocument;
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

async function json(route, data, method = data ? 'POST' : 'GET') {
  const requestToken = token;
  let response;
  try {
    response = await fetch(server + '/api' + route, {
      method,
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
    if (response.status === 401 && requestToken && requestToken === token) await clearSession();
    throw Error(result.error || `工作台请求失败（${response.status}）`);
  }
  return result;
}

function showAccount() {
  control('connection').style.display = user ? 'none' : 'block';
  control('delivery').style.display = user ? 'block' : 'none';
  if (user) {
    control('identity').textContent = user.name;
    control('server-address').textContent = server;
    control('server-address').title = server;
  }
}
async function clearSession() {
  token = '';
  displayedDocument = undefined;
  user = null;
  projects = [];
  selectedProjectId = undefined;
  setProjectMenu(false);
  files = [];
  clearFolders();
  options('file', []);
  showAccount();
  await secureStorage.removeItem(sessionKey);
}
function selectedValue(id) {
  const dropdown = control(id);
  return dropdown.querySelector('sp-menu').children[dropdown.selectedIndex]?.getAttribute('value');
}
function options(id, rows, preferred) {
  const menu = control(id).querySelector('sp-menu');
  const existing = Array.from(menu.children);
  if (
    rows.length &&
    existing.length === rows.length &&
    existing.every(
      (entry, i) =>
        entry.getAttribute('value') === rows[i].value && entry.textContent === rows[i].label
    ) &&
    selectedValue(id) === preferred
  )
    return;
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
function groupFiles(rows) {
  const id = Number(groupId) || null;
  return rows.filter((f) => f.groupId === id && (id !== null || f.creatorId === user.id));
}
function highlightFolder(id) {
  highlightedGroup = id;
  for (const choice of control('group-tree').querySelectorAll('.folder-choice')) {
    const selected = choice.getAttribute('data-group') === id;
    choice.parentNode.classList.toggle('chosen', selected);
    choice.setAttribute('aria-pressed', String(selected));
  }
  const folder = folders.find((g) => String(g.id) === id);
  const add = control('add-group');
  add.title = `在${folder?.path || '项目根目录'}下新增文件夹`;
  add.disabled = loading || !groupId || folder?.canCreateChild === false;
  add.setAttribute('aria-disabled', String(add.disabled));
  control('clear-group').style.display = folder ? 'block' : 'none';
}
function renderFolders() {
  const tree = control('group-tree');
  while (tree.firstChild) tree.removeChild(tree.firstChild);
  const children = new Map(),
    byId = new Map(folders.map((g) => [g.id, g]));
  for (const folder of folders) {
    const parent = byId.has(folder.parentId) ? folder.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(folder);
  }
  const counts = new Map();
  for (const file of files) {
    if (file.groupId === null && file.creatorId !== user.id) continue;
    let id = file.groupId ?? 0;
    while (id != null) {
      counts.set(id, (counts.get(id) || 0) + 1);
      id = byId.get(id)?.parentId;
    }
  }
  function part(tag, text, cls) {
    const element = document.createElement(tag);
    element.textContent = text;
    element.className = cls;
    return element;
  }
  function actionRow(text, cls, label, activate) {
    const node = part('div', text, cls);
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', label);
    node.title = label;
    node.onclick = () => {
      if (!loading) activate();
    };
    node.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        node.onclick();
      }
    };
    return node;
  }
  const project = projects.find((p) => String(p.id) === selectedProjectId);
  const documents = new Map();
  for (const file of files) {
    if (!documents.has(file.groupId)) documents.set(file.groupId, []);
    documents.get(file.groupId).push(file);
  }
  const query = control('folder-search').value.trim().toLowerCase();
  const matches = new Set();
  if (query)
    for (const folder of folders) {
      if (!(folder.path || folder.name).toLowerCase().includes(query)) continue;
      for (
        let ancestor = folder;
        ancestor && !matches.has(ancestor.id);
        ancestor = byId.get(ancestor.parentId)
      )
        matches.add(ancestor.id);
    }
  function add(container, folder) {
    if (query && !matches.has(folder.id)) return;
    const id = String(folder.id),
      open = !!query || !folded.has(id);
    const row = part('div', '', 'folder-entry');
    const arrow = actionRow(
      open ? '▾' : '▸',
      'branch',
      `${open ? '折叠' : '展开'} ${folder.name}`,
      () => {
        if (open) folded.add(id);
        else folded.delete(id);
        renderFolders();
      }
    );
    arrow.setAttribute('aria-expanded', String(open));
    row.appendChild(arrow);
    let lastClick = 0;
    const choice = actionRow(
      folder.name,
      'folder-choice folder-label',
      folder.path || folder.name,
      () => {
        const now = Date.now();
        // Some Photoshop hosts only deliver individual click events.
        if (highlightedGroup === id && now - lastClick < 450) chooseFolder(id);
        else highlightFolder(id);
        lastClick = now;
      }
    );
    choice.setAttribute('data-group', id);
    choice.addEventListener('dblclick', () => {
      if (control('folder-menu').style.display !== 'none') chooseFolder(id);
    });
    choice.onkeydown = (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (loading) return;
      if (event.key === 'Enter') chooseFolder(id);
      else highlightFolder(id);
    };
    const icon = part('div', '', 'folder-icon');
    icon.appendChild(part('div', '', 'folder-tab'));
    icon.onclick = choice.onclick;
    row.appendChild(icon);
    row.appendChild(choice);
    const author = part('div', folder.creatorName || user.name, 'folder-author');
    author.onclick = choice.onclick;
    row.appendChild(author);
    row.appendChild(part('div', String(counts.get(folder.id) || 0), 'folder-count'));
    row.appendChild(
      actionRow('⋯', 'tree-more', `管理 ${folder.name}`, () => editFolder('menu', folder))
    );
    container.appendChild(row);
    if (!open) return;
    const branch = part('div', '', 'folder-children');
    const sub = children.get(folder.id) || [],
      docs = query ? [] : documents.get(folder.id) || [];
    for (const child of sub) add(branch, child);
    for (const file of docs) {
      const enabled = writable(file, project);
      const node = enabled
        ? actionRow('', 'tree-document', `选择 ${file.name}`, () =>
            chooseFolder(id, String(file.id))
          )
        : part('div', '', 'tree-document read-only');
      node.appendChild(part('div', '▤', 'document-icon'));
      const info = part('div', '', 'document-info');
      info.appendChild(
        part(
          'div',
          file.name + (file.creatorPosition ? ` #${file.creatorPosition}` : ''),
          'folder-label'
        )
      );
      info.appendChild(part('div', `创建人 · ${file.creatorName || '未知'}`, 'tree-author'));
      node.appendChild(info);
      branch.appendChild(node);
    }
    if (!query && !sub.length && !docs.length)
      branch.appendChild(part('div', '暂无文件', 'tree-empty'));
    container.appendChild(branch);
  }
  if (groupId !== undefined) for (const folder of children.get(null) || []) add(tree, folder);
  if (query && !matches.size) tree.appendChild(part('div', '没有匹配的文件夹', 'tree-empty'));
  const current = byId.get(Number(groupId));
  control('folder-label').textContent = current?.path || '选择文件夹（可选）';
  control('folder-toggle').title = current?.path || '不选择文件夹时，上传到未分组';
  highlightFolder(byId.has(Number(highlightedGroup)) ? highlightedGroup : '0');
}
function clearFolders() {
  folders = [];
  groupId = treeSignature = undefined;
  setFolderMenu(false);
  renderFolders();
}
function showNameField() {
  control('document-name-row').style.display = selectedValue('file') === 'auto' ? 'flex' : 'none';
}
function listFiles(preferred) {
  const project = projects.find((p) => String(p.id) === selectedProjectId);
  options(
    'file',
    [
      { value: 'auto', label: '按名称新建或更新' },
      ...groupFiles(files)
        .filter((f) => writable(f, project))
        .map((f) => {
          const head = f.releases[0];
          return {
            value: String(f.id),
            label: `${f.name} #${f.id}${head ? ` · V${head.number}${head.confirmed ? ' 已发布' : ' 草稿'}` : ''}`
          };
        })
    ],
    preferred
  );
  showNameField();
}
async function loadFiles(preferredGroup, preferredFile) {
  options('file', []);
  clearFolders();
  files = [];
  control('group-editor').style.display = 'none';
  control('folder-name').value = '';
  control('document-name').value = '';
  const project = projects.find((p) => String(p.id) === selectedProjectId);
  if (!project) {
    return;
  }
  localStorage.setItem(projectPreference(), String(project.id));
  const [groups, documents] = await Promise.all([
    json(`/projects/${project.id}/groups`),
    json(`/projects/${project.id}/documents`)
  ]);
  showFiles(project, groups, documents, preferredGroup, preferredFile);
}
function showFiles(project, groups, documents, preferredGroup, preferredFile) {
  files = documents;
  const context = `${projectPreference()}:${project.id}`;
  folders = groups.filter((g) => g.creatorId === user.id);
  const selected = folders.find((g) => String(g.id) === preferredGroup);
  const nextId = String(selected?.id ?? 0);
  if (treeProject !== context) folded.clear();
  if (treeProject !== context || groupId !== nextId) {
    editFolder(null);
    for (let node = selected; node?.parentId; node = folders.find((g) => g.id === node.parentId))
      folded.delete(String(node.parentId));
  }
  const signature = JSON.stringify([
    context,
    folders,
    files.map((f) => [
      f.id,
      f.groupId,
      f.name,
      f.creatorPosition,
      f.creatorName,
      writable(f, project)
    ])
  ]);
  if (signature !== treeSignature || groupId !== nextId) {
    groupId = nextId;
    treeProject = context;
    treeSignature = signature;
    renderFolders();
  }
  listFiles(preferredFile);
}
async function refreshProjects(silent = false) {
  const stamp = generation;
  const key = activeDocumentKey();
  const switched = key !== displayedDocument;
  const saved = switched ? savedLocation(key) : null;
  const next = (await json('/projects')).filter((p) => p.permissions.includes('upload'));
  if (stamp !== generation || !user) return;
  const prior = selectedProjectId;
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
  if (switched) {
    setProjectMenu(false);
    setFolderMenu(false);
    control('document-name').value = '';
  }
  displayedDocument = key;
  const choicesChanged =
    projects.length !== next.length ||
    next.some((p, i) => p.id !== projects[i].id || p.name !== projects[i].name);
  projects = next;
  showProject(project);
  if (!project) setProjectMenu(false);
  else if (choicesChanged && control('project-menu').style.display !== 'none')
    renderProjectResults();
  if (project) {
    const same = prior === String(project.id);
    showFiles(
      project,
      groups,
      documents,
      switched
        ? saved?.project === String(project.id)
          ? saved.group
          : undefined
        : same
          ? groupId
          : undefined,
      same && !switched ? selectedValue('file') : 'auto'
    );
    if (prior && !same) {
      control('document-name').value = '';
      control('group-editor').style.display = 'none';
    }
  } else {
    files = [];
    clearFolders();
    options('file', []);
  }
  if (!silent || !project)
    status(project ? '在图层面板选中画板、组或图层即可发送。' : '当前账号没有可上传的项目。');
}
async function autoRefresh() {
  if (refreshing || loading || !user || document.hidden === true) return;
  refreshing = true;
  try {
    await refreshProjects(true);
    if (!loading) busy(false);
  } catch {
    /* Keep the current selection during a transient connection failure. */
  } finally {
    refreshing = false;
  }
}
function busy(value) {
  for (const id of [
    'login',
    'disconnect',
    'reload',
    'project',
    'file',
    'folder-toggle',
    'clear-group',
    'add-group',
    'create-group',
    'document-name',
    'send',
    'send-all'
  ])
    control(id).disabled = value;
  if (!value) {
    control('folder-toggle').disabled = !groupId;
    control('project').disabled = !projects.length;
    control('add-group').disabled =
      !groupId || folders.find((g) => String(g.id) === highlightedGroup)?.canCreateChild === false;
    control('file').disabled =
      control('send').disabled =
      control('send-all').disabled =
        !selectedValue('file') || !projects.length;
  }
  for (const node of document.querySelectorAll('.panel-action'))
    node.setAttribute('aria-disabled', String(!!node.disabled));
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
control('reload').onclick = () =>
  run(async () => {
    const bar = control('export-progress');
    bar.style.display = 'none';
    bar.setAttribute('aria-valuenow', '0');
    control('export-fill').style.width = '0%';
    status('正在刷新项目和文件…');
    await refreshProjects();
  });
control('reload').onkeydown = (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    control('reload').click();
  }
};
function showProject(project) {
  selectedProjectId = project && String(project.id);
  control('project-label').textContent = project ? `${project.name} #${project.id}` : '选择项目';
}
function renderProjectResults() {
  const results = control('project-results');
  while (results.firstChild) results.removeChild(results.firstChild);
  const query = control('project-search').value.trim().toLowerCase();
  for (const project of projects) {
    const label = `${project.name} #${project.id}`;
    if (!label.toLowerCase().includes(query)) continue;
    const row = document.createElement('div');
    row.textContent = label;
    row.title = label;
    row.className = 'project-option';
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.setAttribute('aria-pressed', String(String(project.id) === selectedProjectId));
    row.onclick = () =>
      run(async () => {
        setProjectMenu(false);
        if (selectedProjectId !== String(project.id)) {
          showProject(project);
          await loadFiles();
          rememberLocation();
        }
        control('project').focus();
      });
    row.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        row.click();
      }
    };
    results.appendChild(row);
  }
  if (!results.firstChild) results.textContent = '没有匹配的项目';
}
function setProjectMenu(open) {
  control('project-menu').style.display = open ? 'flex' : 'none';
  control('project').setAttribute('aria-expanded', String(open));
  if (open || control('folder-menu').style.display === 'none')
    control('panel-scroll').style.display = open ? 'none' : 'block';
  if (open) {
    control('project-search').value = '';
    renderProjectResults();
    control('project-search').focus();
  }
}
control('project').onclick = () => setProjectMenu(true);
control('project-search').addEventListener('input', renderProjectResults);
control('close-projects').onclick = () => {
  setProjectMenu(false);
  control('project').focus();
};
control('project-menu').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') control('close-projects').click();
});
control('folder-search').addEventListener('input', renderFolders);
control('close-folders').onclick = () => {
  if (!folderAction) return chooseFolder(highlightedGroup);
  setFolderMenu(false);
  control('folder-toggle').focus();
};
function setFolderMenu(open) {
  control('panel-scroll').style.display = open ? 'none' : 'block';
  control('folder-menu').style.display = open ? 'flex' : 'none';
  control('folder-toggle').setAttribute('aria-expanded', String(open));
  if (open) {
    highlightedGroup = groupId;
    control('folder-search').value = '';
    renderFolders();
  } else editFolder(null);
}
function chooseFolder(id, fileId) {
  if (loading) return;
  if (id !== groupId || fileId) {
    groupId = id;
    control('folder-name').value = '';
    listFiles(fileId || 'auto');
    renderFolders();
  }
  rememberLocation();
  setFolderMenu(false);
  control('folder-toggle').focus();
}
control('folder-toggle').onclick = () => {
  if (!loading && groupId) setFolderMenu(control('folder-menu').style.display === 'none');
};
control('folder-toggle').onkeydown = (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    control('folder-toggle').onclick();
  }
};
control('clear-group').onclick = () => highlightFolder('0');
control('group-tree').onclick = (event) => {
  if (event.target === control('group-tree')) highlightFolder('0');
};
document.addEventListener(
  'click',
  (event) => {
    if (
      control('folder-menu').style.display !== 'none' &&
      !control('folder-picker').contains(event.target) &&
      !control('folder-menu').contains(event.target)
    )
      setFolderMenu(false);
  },
  true
);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && control('folder-menu').style.display !== 'none') {
    setFolderMenu(false);
    control('folder-toggle').focus();
  }
});
control('file').addEventListener('change', showNameField);
function editFolder(mode, folder) {
  folderAction = mode ? { mode, folder, project: selectedProjectId } : null;
  control('folder-search').style.display = mode ? 'none' : 'block';
  control('group-tree').style.display = mode ? 'none' : 'flex';
  control('folder-actions').style.display = mode ? 'none' : 'flex';
  control('group-editor').style.display = mode ? 'flex' : 'none';
  if (!mode) return;
  control('create-path').textContent = folder?.path || '项目根目录';
  const menu = mode === 'menu';
  control('folder-commands').style.display = menu ? 'flex' : 'none';
  control('child-group').disabled = folder?.canCreateChild === false;
  control('rename-group').disabled = control('delete-group').disabled = folder?.canDelete === false;
  control('folder-form').style.display = menu ? 'none' : 'flex';
  const remove = mode === 'delete';
  control('delete-hint').style.display = remove ? 'block' : 'none';
  const name = control('folder-name');
  name.style.display = remove ? 'none' : 'block';
  name.value = mode === 'rename' ? folder.name : '';
  name.placeholder =
    mode === 'rename' ? '新的文件夹名称' : folder ? '子文件夹名称' : '一级文件夹名称';
  control('create-group').textContent = remove
    ? '确认删除'
    : mode === 'rename'
      ? '保存名称'
      : '创建';
  if (!menu && !remove) name.focus();
}
control('sibling-group').onclick = () =>
  editFolder(
    'create',
    folders.find((g) => g.id === folderAction.folder.parentId)
  );
control('add-group').onclick = () =>
  editFolder(
    'create',
    folders.find((g) => String(g.id) === highlightedGroup)
  );
for (const [id, mode] of [
  ['child-group', 'create'],
  ['rename-group', 'rename'],
  ['delete-group', 'delete']
]) {
  control(id).onclick = () => editFolder(mode, folderAction.folder);
}
control('cancel-group').onclick = () => editFolder(null);
control('create-group').onclick = () =>
  run(async () => {
    if (!folderAction || folderAction.project !== selectedProjectId) return;
    const { mode, folder, project } = folderAction;
    const route = `/projects/${project}/groups`,
      name = control('folder-name').value.trim();
    if (mode !== 'delete' && !name) throw Error('请输入文件夹名称。');
    const file = selectedValue('file');
    if (mode === 'create') {
      const group = await json(route, { name, parentId: folder?.id ?? null });
      const groups = await json(route);
      const current = projects.find((p) => String(p.id) === project);
      for (let parent = folder; parent; parent = folders.find((g) => g.id === parent.parentId))
        folded.delete(String(parent.id));
      control('folder-search').value = '';
      highlightedGroup = String(group.id);
      editFolder(null);
      showFiles(current, groups, files, groupId, file);
      control('group-tree').querySelector('.chosen .folder-choice')?.focus();
      return;
    } else if (mode === 'rename') await json(`${route}/${folder.id}`, { name }, 'PATCH');
    else if (mode === 'delete') await json(`${route}/${folder.id}`, undefined, 'DELETE');
    else return;
    const draftName = control('document-name').value;
    await loadFiles(groupId, file);
    rememberLocation();
    control('document-name').value = draftName;
    status(mode === 'rename' ? `已重命名为「${name}」。` : `已删除文件夹「${folder.name}」。`);
  });

async function target(name) {
  if (displayedDocument !== activeDocumentKey()) await refreshProjects(true);
  if (displayedDocument !== activeDocumentKey()) throw Error('当前设计稿已切换，请重新发送。');
  const project = projects.find((p) => String(p.id) === selectedProjectId);
  if (!user || !project) throw Error('请先登录并选择目标项目。');
  const selected = selectedValue('file');
  if (!selected || !groupId) throw Error('请先刷新并选择目标分组。');
  const documentName = selected === 'auto' ? control('document-name').value.trim() || name : name;
  const latest = groupFiles(await json(`/projects/${project.id}/documents`));
  const matches = latest.filter((f) => f.name.toLowerCase() === documentName.toLowerCase());
  if (selected === 'auto' && matches.length > 1)
    throw Error('有多个同名文件，请在设计文件列表中选择目标。');
  const file = selected === 'auto' ? matches[0] : latest.find((f) => String(f.id) === selected);
  if (!file && selected !== 'auto') throw Error('目标文件已移除，请刷新项目和文件。');
  if (file && !writable(file, project)) throw Error('当前账号不能编辑该文件或其最新草稿。');
  const head = file?.releases[0];
  return {
    pid: project.id,
    body: {
      format: 'plugin',
      name: file?.name || documentName,
      ...(!file && { documentName }),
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
  const xhr = onProgress && typeof XMLHttpRequest !== 'undefined' && new XMLHttpRequest();
  if (xhr && xhr.upload) {
    let timer;
    await new Promise((resolve, reject) => {
      xhr.open('POST', url);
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
        let message;
        try {
          message = JSON.parse(xhr.responseText).error;
        } catch {
          /* Non-JSON response. */
        }
        reject(Error(message || `上传失败（${xhr.status}）`));
      };
      xhr.onerror = xhr.ontimeout = () => reject(Error('上传中断，请检查与工作台的连接。'));
      xhr.onabort = () => reject(Error('上传已取消。'));
      xhr.send(bytes.buffer);
    }).finally(() => clearInterval(timer));
    return job.id;
  }
  // Some UXP hosts expose fetch without XHR upload events. Read the receiver's rate there.
  let active = true;
  let timer;
  async function poll() {
    try {
      const jobs = await json('/import-jobs');
      const current = jobs.find((entry) => entry.id === job.id);
      if (active && current?.phase === 'uploading')
        onProgress(current.progress / 100, delta?.reused, current.bytesPerSecond);
    } catch {
      /* Speed reporting is optional when the status endpoint is unavailable. */
    } finally {
      if (active) timer = setTimeout(poll, 1000);
    }
  }
  if (onProgress) timer = setTimeout(poll, 750);
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    headers: { 'Content-Type': contentType, 'X-Upload-Ticket': job.token },
    body: bytes.buffer
  }).finally(() => {
    active = false;
    clearTimeout(timer);
  });
  if (!response.ok) throw Error((await response.json()).error || `上传失败（${response.status}）`);
  return job.id;
}
module.exports = { target, upload, run };
run(initialize);
setInterval(autoRefresh, 30000);
document.addEventListener('visibilitychange', autoRefresh);

setInterval(() => {
  if (user && displayedDocument !== activeDocumentKey()) void autoRefresh();
}, 750);
