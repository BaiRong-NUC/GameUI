import { storageDashboard } from '../project-library/storage-dashboard.js';
import '../shared/workspace-watch.js';
import { requestName } from '../identity/name-requests.js';
import { openInbox, refreshOpenInbox } from '../identity/inbox.js';
import { $, api, apiUrl, el, notice, handle, button, close, brand } from '../shared/ui.js';
import { loadingState, loadFailure } from '../shared/loading.js';
import { reviewFile, filePanelActions } from './review-file.js';
import { roleName } from '../identity/roles.js';
import { boardHomeGroup, projectCanvas } from '../boards/project-canvas.js';
import { boardHistories, enterCanvas, leaveCanvas } from '../boards/canvas-undo.js';
import { reviewShell } from '../boards/review-shell.js';
import { sliceEditor } from '../assets/slice-editor.js';
import { sliceBoards } from '../assets/asset-info.js';
import { projectLibrary } from '../project-library/library.js';
import { memberSettings } from '../settings/members.js';
import { newProject } from '../project-library/new-project.js';
import { watchImportJobs } from '../imports/job-status.js';
import { pluginDownloadButton } from '../imports/plugin-download.js';
import { auth } from '../identity/login.js';
import { projectFiles } from '../project-files/files.js';
import { folderScope, initialFolder } from '../project-files/folder-scope.js';
import { avatar, projectPeople, roleBadges } from '../identity/avatars.js';

const root = $('#app'),
  state = {
    project: null,
    page: 'library',
    doc: null,
    release: null,
    board: null,
    tab: 'board'
  };
let user,
  navigation,
  files,
  groups = [],
  settings,
  routeVersion = 0,
  loadingDocs = false,
  loadError = '',
  catalogRequest,
  projects = [],
  docs = [],
  row = null,
  boards = [],
  cleanup = () => {},
  generation = 0;
const token = () => new URLSearchParams(location.hash.slice(1)).get('invite');
let stopJobs;
let inboxTotal = 0,
  inboxRequest = 0;
let savingFolder = Promise.resolve();
function rememberFolder(key) {
  const path = `/projects/${state.project}/recent-folder`;
  const groupId = key === 'none' ? null : Number(key);
  savingFolder = savingFolder
    .then(() => api(path, { groupId }, 'PUT'))
    .catch((error) => notice(error.message));
}
function switchFolders(group, compare) {
  const url = new URL(location.href);
  const next = { ...history.state };
  if (compare) next.compareFolders = compare;
  else {
    delete next.compareFolders;
    const key = String(group ?? 'none');
    url.searchParams.set('group', key);
    rememberFolder(key);
  }
  history.pushState(next, '', url);
  files.setSelectedBoards([], true);
  render();
}
let liveKey,
  stopLive,
  retryContent,
  pendingContent = false,
  pointerDown = false;
window.addEventListener(
  'pointerdown',
  () => {
    pointerDown = true;
  },
  true
);
for (const name of ['pointerup', 'pointercancel', 'blur'])
  window.addEventListener(
    name,
    () => {
      pointerDown = false;
    },
    true
  );
function editing() {
  return (
    pointerDown ||
    files?.isSorting() ||
    cleanup.isSaving?.() ||
    $('#dialog').open ||
    !!document.querySelector(':popover-open, .annotation-form, .review-composer:not([hidden])') ||
    document.activeElement?.matches(
      'textarea,input:not([type=button]):not([type=checkbox]),[contenteditable=true]'
    )
  );
}
function scheduleContent(delay = 350) {
  pendingContent = true;
  clearTimeout(retryContent);
  retryContent = setTimeout(async () => {
    if (!pendingContent || state.page !== 'project' || document.hidden) return;
    if (loadingDocs || editing()) return scheduleContent();
    pendingContent = false;
    try {
      await loadDocs(undefined, true, true);
    } catch {
      if (state.page === 'project') scheduleContent(Math.min(30000, Math.max(1000, delay * 2)));
    }
  }, delay);
}
function syncWorkspace() {
  const key =
    navigation &&
    !document.hidden &&
    JSON.stringify([user.id, state.page, state.project, state.release]);
  if (key === liveKey) return;
  stopLive?.();
  liveKey = key;
  if (!key) return;
  const scope = `project=${state.project || ''}&release=${state.release || ''}`;
  stopLive = globalThis.watchGameUIWorkspace(
    async (since, signal) => {
      const res = await fetch(apiUrl(`/changes?${scope}&since=${since}`), {
        signal,
        cache: 'no-store'
      });
      if (!res.ok) throw Object.assign(Error('工作台同步失败'), { status: res.status });
      return res.json();
    },
    async (next, prev) => {
      if (next.catalog !== prev?.catalog) await refreshAccess();
      if (liveKey !== key) return;
      if (next.jobs !== prev?.jobs) await stopJobs?.refresh();
      if (
        next.inbox !== prev?.inbox ||
        next.content !== prev?.content ||
        next.catalog !== prev?.catalog
      )
        await Promise.all([refreshInboxBadge(), refreshOpenInbox()]);
      if (liveKey !== key) return;
      if (next.comments !== prev?.comments) await cleanup.comments?.();
      if (next.content !== prev?.content) {
        if (state.page === 'project') scheduleContent();
        if (state.page === 'library') navigation.refreshStats();
        if (state.page === 'storage' && prev) render();
      }
      if (
        state.page === 'settings' &&
        (next.directory !== prev?.directory || next.catalog !== prev?.catalog)
      )
        await settings?.refresh?.();
    },
    async (error) => {
      if (error.status === 401) return openWorkspace();
      await refreshAccess();
      await stopJobs?.refresh();
      if (state.page === 'project') scheduleContent();
    }
  );
}
async function boot() {
  inboxRequest++;
  inboxTotal = 0;
  stopLive?.();
  liveKey = undefined;
  stopJobs?.();
  const route = ++routeVersion;
  cleanup();
  files?.destroy();
  files = settings = null;
  navigation = null;
  generation++;
  catalogRequest = null;
  const session = await api('/session');
  if (route !== routeVersion) return;
  if (user?.id !== session.user?.id) boardHistories.clear();
  user = session.user;
  if (!user || location.hash) leaveCanvas();
  const registrationToken = new URLSearchParams(location.hash.slice(1)).get('workspace-invite');
  if (registrationToken) return auth({ root, session, registrationToken, user, boot });
  const t = token();
  if (t) {
    let invitation;
    try {
      invitation = await api('/invites/' + t);
    } catch (e) {
      notice(e.message);
      window.history.replaceState(null, '', location.pathname + location.search);
      return boot();
    }
    if (route === routeVersion)
      return auth({ root, session, invitation, user, boot, inviteToken: t });
    return;
  }
  if (!user) return auth({ root, session, user, boot });
  stopJobs = watchImportJobs((job, fromHere) => {
    if (fromHere && state.page === 'project' && state.project === job.pid && !$('#dialog').open)
      void openDesign(job.result.doc, null, job.result.id);
  });
  navigation = projectLibrary(
    user,
    refreshAccess,
    (id) => navigate(id),
    () =>
      newProject(async (id) => {
        await loadProjects();
        await navigate(id);
      })
  );
  await loadProjects();
  if (route === routeVersion) await applyLocation();
}
async function loadProjects() {
  const owner = navigation;
  const request = (catalogRequest ??= api('/projects'));
  let list;
  try {
    list = await request;
  } finally {
    if (catalogRequest === request) catalogRequest = null;
  }
  if (!owner || owner !== navigation) return false;
  const changed = JSON.stringify(projects) !== JSON.stringify(list);
  if (changed) projects = list;
  navigation.update(projects);
  return changed;
}
const managedProjects = () => projects.filter((p) => p.permissions.includes('invite'));
async function refreshAccess() {
  const owner = navigation;
  if (!owner) return;
  const session = await api('/session');
  if (owner !== navigation) return;
  if (session.user?.id !== user.id || session.user.admin !== user.admin) {
    location.reload();
    return;
  }
  const hadSettings = !!(user.admin || managedProjects().length);
  const settingsChoices = () =>
    JSON.stringify(managedProjects().map((p) => [p.id, navigation.projectLabel(p)]));
  const oldChoices = state.page === 'settings' && settingsChoices();
  const previous = projects.find((p) => p.id === state.project);
  const renamed = user.name !== session.user.name;
  Object.assign(user, session.user);
  if (!(await loadProjects()) && !renamed) return;
  const current = projects.find((p) => p.id === state.project);
  if (
    (state.project &&
      (!current ||
        previous?.role !== current.role ||
        previous?.permissions.includes('invite') !== current.permissions.includes('invite'))) ||
    (state.page === 'settings' && oldChoices !== settingsChoices())
  )
    return applyLocation();
  if (hadSettings !== !!(user.admin || managedProjects().length)) return render();
  if (state.page === 'project' && current) {
    root
      .querySelector('.people-trigger')
      ?.replaceWith(projectPeople(current, user.admin ? refreshAccess : undefined));
    const label = navigation.projectLabel(current);
    const crumb = root.querySelector('.project-bar .crumb');
    if (crumb) crumb.textContent = crumb.title = label;
    scheduleContent();
  }
  root.querySelector('.account-bar')?.replaceWith(profile(current));
}
function navigate(pid, page = pid ? 'project' : 'library') {
  const url = new URL(location.href);
  for (const key of ['doc', 'version', 'tab', 'board', 'group', 'comment', 'reply'])
    url.searchParams.delete(key);
  if (pid) url.searchParams.set('project', pid);
  else url.searchParams.delete('project');
  if (page === 'storage') url.searchParams.set('dashboard', 'storage');
  else url.searchParams.delete('dashboard');
  if (page === 'settings') url.searchParams.set('settings', 'members');
  else url.searchParams.delete('settings');
  if (url.href !== location.href) {
    let library = window.history.state?.library;
    if (state.page === 'library') {
      library = navigation.snapshot(page === 'project' ? pid : undefined);
      window.history.replaceState({ library }, '');
    }
    window.history.pushState({ library }, '', url);
  }
  return applyLocation();
}
function applyLocation(selection) {
  clearTimeout(retryContent);
  pendingContent = false;
  const query = new URLSearchParams(location.search),
    raw = query.get('project');
  const project = projects.find((p) => String(p.id) === raw);
  let page = query.get('settings') === 'members' ? 'settings' : project ? 'project' : 'library';
  if (query.get('dashboard') === 'storage') page = 'storage';
  if (
    (raw !== null && !project) ||
    (page === 'settings' && !user.admin && !managedProjects().length)
  ) {
    window.history.replaceState(null, '', location.pathname);
    notice('当前账号无法访问此页面');
    page = 'library';
  }
  const pid = page === 'library' ? null : project?.id;
  enterCanvas(user.id, page === 'project' && !query.has('doc') ? pid : null);
  const previousCanvas =
    page === 'project' &&
    state.project === pid &&
    query.has('doc') &&
    root.querySelector('.canvas-shell, .review-shell');
  if ($('#dialog').open) close();
  files?.destroy();
  files = settings = null;
  routeVersion++;
  generation++;
  Object.assign(state, { project: pid, page, doc: null, release: null, board: null, tab: 'board' });
  docs = [];
  groups = [];
  row = null;
  boards = [];
  loadError = '';
  loadingDocs = page === 'project';
  if (page === 'settings')
    settings = memberSettings(
      user,
      managedProjects(),
      pid,
      navigation.projectLabel,
      loadProjects,
      navigation.preferences
    );
  if (page === 'project') {
    state.doc = Number(query.get('doc')) || null;
    state.overview = !query.has('doc');
    state.board = query.get('board');
    state.release = Number(query.get('version')) || null;
    if (
      !state.overview &&
      ['assets', 'compare', 'release', 'layers', 'slices'].includes(query.get('tab'))
    )
      state.tab = query.get('tab') === 'release' && !state.board ? 'compare' : query.get('tab');
    navigation.visit(pid);
    if (state.overview)
      files = projectFiles(
        project,
        openDesign,
        loadDocs,
        switchFolders,
        (id, group, locate, ids) => {
          if (ids && cleanup.restoreSelection && ids.every(cleanup.hasBoard))
            return cleanup.restoreSelection(ids);
          const scope = String(group ?? 'none');
          if (
            !ids &&
            (folderScope().includes(scope) ||
              (cleanup.hasBoard?.(id) && history.state?.compareFolders)) &&
            cleanup.selectBoard?.(id, locate)
          )
            return;
          // The tree also lists boards outside the currently filtered canvas.
          const content = root.querySelector('.canvas-shell .content');
          if (!content || !docs.some((d) => d.boards?.some((b) => b.id === id))) return;
          if (ids) switchFolders(group, [...new Set([...folderScope(), scope])]);
          else switchFolders(group);
          if (ids) cleanup.restoreSelection?.(ids);
          else cleanup.selectBoard?.(id, locate);
        },
        canvasHistory
      );
  }
  if (previousCanvas) {
    cleanup();
    cleanup = () => {};
    previousCanvas.inert = true;
    previousCanvas.setAttribute('aria-busy', 'true');
    setTimeout(() => {
      if (previousCanvas.isConnected && previousCanvas.inert && loadingDocs) render();
    }, 240);
  } else render();
  syncWorkspace();
  if (page === 'library') navigation.restore(window.history.state?.library);
  else window.scrollTo(0, 0);
  if (page === 'project') return loadDocs(selection);
}
async function openDesign(
  doc,
  board,
  version,
  { tab = null, replace = false, selectedSlice, boardKey, group } = {}
) {
  const url = new URL(location.href);
  if (group !== undefined) {
    url.searchParams.set('group', group ?? 'none');
    if (state.overview && !url.searchParams.has('doc') && url.href !== location.href)
      window.history.replaceState(window.history.state, '', url);
  }
  url.searchParams.delete('comment');
  url.searchParams.delete('reply');
  for (const [key, value] of Object.entries({ doc, board, version, tab })) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  if (url.href !== location.href)
    window.history[replace ? 'replaceState' : 'pushState'](window.history.state, '', url);
  await applyLocation({ selectedSlice, boardKey });
  return !loadError;
}
function rememberView(
  doc,
  { pinned = new URLSearchParams(location.search).has('version'), push = false } = {}
) {
  const url = new URL(location.href);
  const group = url.searchParams.get('group');
  if (group && group !== 'none' && !groups.some((g) => String(g.id) === group))
    url.searchParams.delete('group');
  const selection = {
    doc: doc?.id,
    board: state.board,
    version: doc && pinned ? row?.id : null,
    tab: state.tab === 'board' ? null : state.tab
  };
  for (const [key, value] of Object.entries(selection)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  if (url.href !== location.href)
    window.history[push ? 'pushState' : 'replaceState'](window.history.state, '', url);
}
function boardsForRelease(doc, release) {
  if (!release) return [];
  // Build partial boards before applying the workspace filter. Slices belonging to a
  // deleted whole board must not bring it back as a synthetic board.
  const snapshot = sliceBoards(release.items).map((board) => {
    const styles = release.inspectionStyles?.[board.id];
    if (!styles) return board;
    return {
      ...board,
      layers: board.layers.map((layer) => ({ ...layer, ...styles[layer.layerId] }))
    };
  });
  if (!snapshot.length || release.id !== doc.releases[0]?.id) return snapshot;
  const visible = new Map(doc.boards.map((b) => [b.id, b]));
  const result = [];
  for (const board of snapshot) {
    const entry = visible.get(board.id);
    if (board.partial) result.push(board);
    else if (entry) result.push({ ...board, name: entry.name, groupIds: entry.groupIds });
  }
  // A document with only removed boards returns to the canvas. An originally
  // boardless release returns [] above and can still open its source files.
  return result.length ? result : null;
}
function selectBoardForRelease(choices, id, key) {
  return (
    (key != null && choices.find((b) => b.key === key)) ||
    choices.find((b) => String(b.id) === String(id)) ||
    choices[0]
  );
}
let foregroundReads = 0;
async function loadDocs(result, retryMissingRelease = true, background = false) {
  if (background && foregroundReads) return scheduleContent();
  if (!background) foregroundReads++;
  try {
    await readDocs(result, retryMissingRelease, background);
  } finally {
    if (!background) foregroundReads--;
  }
}
async function readDocs(result, retryMissingRelease, background) {
  const ticket = ++generation;
  const oldBoardId = state.board;
  try {
    const base = `/projects/${state.project}`;
    const [list, groupList, recent] = await Promise.all([
      api(`/projects/${state.project}/documents?canvas=1`),
      api(`${base}/groups`),
      state.overview && (!background || !new URLSearchParams(location.search).has('group'))
        ? savingFolder.then(() => api(`${base}/recent-folder`))
        : null
    ]);
    if (ticket !== generation) return;
    const doc = list.find((d) => d.id === state.doc);
    if (!state.overview && !doc) {
      if (background && editing()) return scheduleContent();
      notice('此设计文件已不可访问');
      return openDesign(null, null, null, { replace: true });
    }
    const query = new URLSearchParams(location.search);
    const version = Number(query.get('version'));
    const pinned = doc?.releases.find((r) => r.id === version);
    const release = pinned ?? doc?.releases[0];
    let current = null;
    if (release) {
      try {
        current = await api('/releases/' + release.id);
      } catch (error) {
        if (ticket !== generation) return;
        if (error.status === 404 && retryMissingRelease) return loadDocs(result, false, background);
        throw error;
      }
    }
    if (ticket !== generation) return;
    const sameRelease = JSON.stringify(current) === JSON.stringify(row);
    if (
      background &&
      !loadError &&
      sameRelease &&
      JSON.stringify([list, groupList]) === JSON.stringify([docs, groups])
    )
      return;
    if (background && editing()) return scheduleContent();
    const previousDoc = doc && docs.find((d) => d.id === doc.id);
    const nextBoards = boardsForRelease(doc, current);
    if (!nextBoards) return openDesign(null, null, null, { replace: true });
    // Moving boards on the canvas and new comment pins only require refreshing the tree.
    const sameDocument =
      previousDoc &&
      JSON.stringify({ ...doc, boards: undefined }) ===
        JSON.stringify({ ...previousDoc, boards: undefined }) &&
      nextBoards.length === boards.length &&
      nextBoards.every(
        (b, i) =>
          b.id === boards[i].id &&
          b.name === boards[i].name &&
          JSON.stringify(b.groupIds) === JSON.stringify(boards[i].groupIds)
      );
    const previousBoard = boards.find((b) => b.id === state.board);
    docs = list;
    groups = groupList;
    if (state.overview) {
      const url = new URL(location.href);
      const key = url.searchParams.get('group');
      const valid = (id) => id === 'none' || groups.some((g) => String(g.id) === id);
      const next = { ...history.state };
      if (next.compareFolders) next.compareFolders = next.compareFolders.filter(valid);
      if (!valid(key)) {
        const folder = initialFolder(docs, groups, recent);
        url.searchParams.set('group', folder);
        if (!next.compareFolders && recent?.folder !== folder && docs.some((d) => d.boards.length))
          rememberFolder(folder);
      }
      history.replaceState(next, '', url);
    }
    if (background && sameDocument && sameRelease && !loadError) {
      cleanup.updateTree?.(docs, groups);
      return;
    }
    if (query.has('version') && !pinned && doc && release)
      notice('原交付版本已不可访问，已打开当前可见版本');
    boards = nextBoards;
    const board = selectBoardForRelease(
      boards,
      state.board,
      result?.boardKey ?? previousBoard?.key
    );
    if (!board && state.tab === 'release') state.tab = 'compare';
    if (!board && ['layers', 'slices'].includes(state.tab)) state.tab = 'assets';
    state.board = board?.id;
    state.release = release?.id;
    row = current;
    rememberView(doc, { pinned: !!pinned });
    loadError = '';
  } catch (error) {
    if (ticket !== generation) return;
    if (background) {
      if ([401, 403, 404].includes(error.status)) await refreshAccess();
      throw error;
    }
    docs = [];
    row = null;
    boards = [];
    loadError = error.message;
    loadingDocs = false;
    render();
    if ([401, 403, 404].includes(error.status)) await refreshAccess();
    return;
  }
  loadingDocs = false;
  const position = background && oldBoardId === state.board && cleanup.snapshot?.();
  render(result?.selectedSlice);
  if (position) cleanup.restore?.(position);
  syncWorkspace();
}
function profile(project) {
  const footer = el('footer', null, 'account-bar');
  const identity = el('span', null, 'profile-identity');
  const isOwner = project?.role === 'owner';
  const isLead = project?.leads.some((person) => person.id === user.id);
  const role = roleName[project?.role] ?? (projects.length ? '工作台成员' : '暂无项目');
  identity.append(
    el('span', user.admin || isOwner ? user.name : `${user.name} · ${role}`),
    ...roleBadges(user.admin, isOwner || isLead)
  );
  const changeName = button('', () => requestName(user, boot), 'profile-name');
  changeName.title = user.admin ? '修改显示名' : '申请改名';
  changeName.setAttribute('aria-label', `${user.name} · ${changeName.title}`);
  changeName.append(identity);
  footer.append(
    avatar(user),
    changeName,
    button(
      '退出',
      async () => {
        await leaveCanvas();
        await api('/logout', {});
        location.replace(location.pathname);
      },
      'exit'
    )
  );
  return footer;
}
function settingsButton() {
  return button('设置', () => navigate(state.project, 'settings'));
}
function paintInboxBadge(entry) {
  entry.classList.toggle('has-unread', inboxTotal > 0);
  entry.setAttribute(
    'aria-description',
    inboxTotal ? `${inboxTotal} 条未读通知或待处理请求` : '没有新通知'
  );
}
async function refreshInboxBadge() {
  const request = ++inboxRequest;
  const counts = await api('/me/inbox-counts');
  if (request !== inboxRequest) return;
  inboxTotal = counts.comments + counts.updates + (counts.requests || 0);
  const entry = root.querySelector('.inbox-trigger');
  if (entry) paintInboxBadge(entry);
}
function inboxButton() {
  const entry = button('', () => openInbox(user.admin, refreshInboxBadge), 'inbox-trigger');
  const icon = el('span', null, 'inbox-icon');
  icon.setAttribute('aria-hidden', 'true');
  entry.append(icon, el('span', '信箱'));
  entry.setAttribute('aria-haspopup', 'dialog');
  paintInboxBadge(entry);
  return entry;
}
function canvasHistory() {
  const key = JSON.stringify([state.project, folderScope().sort()]);
  if (!boardHistories.has(key)) boardHistories.set(key, []);
  return boardHistories.get(key);
}
function mountProjectCanvas(content) {
  cleanup = projectCanvas(
    content,
    docs,
    groups,
    openDesign,
    files.setSelectedBoards,
    canvasHistory(),
    state.project,
    loadDocs
  );
  if (files.groupSelected) cleanup.selectGroup?.();
  else if (files.selectedBoards.size) {
    if (cleanup.restoreSelection) cleanup.restoreSelection(files.selectedBoards);
    else files.setSelectedBoards([]);
  }
}
function render(selectedSlice) {
  const fileFocus = files?.focusedControl();
  cleanup();
  cleanup = () => {};
  root.replaceChildren();
  const project = projects.find((p) => p.id === state.project),
    doc = docs.find((d) => d.id === state.doc),
    perms = project?.permissions ?? [];
  const canManage = user.admin || managedProjects().length;
  if (state.page !== 'project') {
    const top = el('header', null, 'workspace-bar');
    const inner = el('div', null, 'workspace-bar-inner');
    const nav = el('nav', null, 'workspace-nav');
    nav.setAttribute('aria-label', '工作台导航');
    const inSettings = state.page === 'settings';
    const dashboard = state.page === 'storage';
    function pageTab(page, label, pid = null) {
      if (page !== state.page) return button(label, () => navigate(pid, page));
      const current = el('span', label);
      current.setAttribute('aria-current', 'page');
      return current;
    }
    nav.append(pageTab('library', '项目库'));
    if (canManage) nav.append(pageTab('settings', '设置', state.project));
    nav.append(pageTab('storage', '数据大屏'));
    nav.append(inboxButton(), pluginDownloadButton());
    if (project) nav.append(button('返回项目', () => navigate(project.id)));
    inner.append(brand(), nav, profile());
    top.append(inner);
    root.append(top, dashboard ? storageDashboard() : inSettings ? settings : navigation.panel);
    return;
  }
  if (!state.overview) {
    const board = boards.find((item) => item.id === state.board);
    const openFilePanel = (tab, id = state.board, selectedSlice) =>
      openDesign(doc.id, id, new URLSearchParams(location.search).get('version'), {
        tab,
        selectedSlice
      });
    const openVersion = (id, tab = 'release') =>
      openDesign(doc.id, state.board, id, {
        tab,
        boardKey: boards.find((b) => b.id === state.board)?.key
      });
    const context = {
      project,
      docs,
      groups,
      doc,
      board,
      boards,
      row,
      user,
      openDesign,
      openVersion,
      openFilePanel,
      reload: () => loadDocs(),
      tab: state.tab,
      selectedSlice,
      openSlice:
        doc?.canEdit &&
        row &&
        row.id === doc.releases[0]?.id &&
        (row.confirmed
          ? !doc.releases.some((r) => !r.confirmed)
          : project.role === 'owner' || row.author === user.id)
          ? (item, draw) =>
              sliceEditor(
                row,
                item,
                (result, selectedSlice) => {
                  if (selectedSlice)
                    return openDesign(doc.id, board?.id, result.id, {
                      tab: 'layers',
                      boardKey: board?.key,
                      selectedSlice
                    });
                },
                draw
              )
          : null,
      mountFileActions: (menu, run) => filePanelActions(menu, context, run),
      selectComparedVersion(next) {
        generation++;
        const currentDoc = docs.find((d) => d.id === doc.id);
        const nextBoards = boardsForRelease(currentDoc, next);
        if (!nextBoards) {
          void openDesign(null);
          return false;
        }
        const active = boards.find((b) => b.id === state.board);
        const nextBoard = selectBoardForRelease(nextBoards, state.board, active?.key);
        boards = nextBoards;
        state.board = nextBoard?.id;
        state.release = next.id;
        row = next;
        rememberView(doc, { pinned: true, push: true });
        syncWorkspace();
        if (!!nextBoard !== !!active || !!nextBoard?.partial !== !!active?.partial) {
          render();
          return false;
        }
        return true;
      },
      status: loadError || (loadingDocs && (state.board ? '正在打开画板…' : '正在打开设计文件…')),
      retry: loadError && (() => applyLocation())
    };
    if (board && ['board', 'release', 'slices', 'layers'].includes(state.tab)) {
      cleanup = reviewShell(root, {
        ...context,
        closeBoard() {
          // Shared links may open a board without a previous canvas folder.
          const scope = new URLSearchParams(location.search).get('group');
          const entry = doc.boards?.find((b) => b.id === board.id || b.key === board.key);
          return openDesign(null, null, null, {
            group: scope ?? boardHomeGroup(doc, entry ?? board)
          });
        },
        setBoardTab(tab) {
          if (state.tab === tab) return;
          state.tab = tab;
          rememberView(doc, { push: true });
        }
      });
    } else cleanup = reviewFile(root, context);
    return;
  }
  const app = el('div', null, 'shell canvas-shell'),
    side = el('aside', null, 'sidebar'),
    main = el('div', null, 'workspace');
  root.append(app);
  app.append(side, main);
  const projectLabel = navigation.projectLabel(project);
  const back = button('项目库', () => navigate(null), 'project-rail-back');
  back.setAttribute('aria-label', '返回项目库');
  back.title = '返回项目库';
  const host = el('div', null, 'file-host');
  side.append(host);
  files.mount(host, loadingDocs ? null : docs, groups, fileFocus);
  const header = el('header', null, 'topbar project-bar'),
    crumb = el('span', projectLabel, 'crumb');
  crumb.title = projectLabel;
  const projectNav = el('nav', null, 'project-crumbs');
  projectNav.setAttribute('aria-label', '项目导航');
  projectNav.append(back, crumb);
  const headerMeta = el('div', null, 'project-header-meta');
  headerMeta.append(projectPeople(project, user.admin ? refreshAccess : undefined));
  headerMeta.append(inboxButton());
  if (canManage) headerMeta.append(settingsButton());
  headerMeta.append(profile(project));
  header.append(projectNav, el('div', null, 'canvas-context'), files.trigger, headerMeta);
  main.append(header);
  const content = el('div', null, 'content');
  main.append(content);
  if (loadingDocs || loadError) {
    content.append(
      loadError ? loadFailure(loadError, () => applyLocation()) : loadingState('正在加载设计文件…')
    );
    return;
  }
  if (docs.length) {
    mountProjectCanvas(content);
    return;
  }
  const empty = el('section', null, 'welcome');
  empty.append(
    el('span', '设计文件', 'eyebrow'),
    el('h1', '项目还没有可查看的交付'),
    el(
      'p',
      perms.includes('upload')
        ? '在 Photoshop 的「GameUI 交付」插件中选择此项目并上传画板。'
        : '美术上传的草稿和已发布画板会显示在这里。',
      'muted'
    )
  );
  content.append(empty);
  return;
}
function openWorkspace() {
  root.replaceChildren(loadingState('正在打开工作台…'));
  boot().catch((e) => root.replaceChildren(loadFailure(e.message, openWorkspace)));
}
window.history.scrollRestoration = 'manual';
window.addEventListener('hashchange', openWorkspace);
window.addEventListener(
  'popstate',
  handle(async () => {
    if (!navigation || location.hash) return;
    const version = ++routeVersion;
    await loadProjects();
    if (version === routeVersion) await applyLocation();
  })
);
window.addEventListener('focus', syncWorkspace);
document.addEventListener('visibilitychange', syncWorkspace);
openWorkspace();
