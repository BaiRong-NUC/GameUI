import { storageDashboard } from '../project-library/storage-dashboard.js';
import { requestName, nameInbox } from '../identity/name-requests.js';
import { actionMenu } from '../shared/action-menu.js';
import { signature } from '../identity/signature.js';
import {
  $,
  api,
  apiUrl,
  el,
  notice,
  handle,
  button,
  link,
  select,
  modal,
  close,
  time,
  brand
} from '../shared/ui.js';
import { roleName } from '../identity/roles.js';
import { boardView } from '../boards/board.js';
import { projectCanvas } from '../boards/project-canvas.js';
import { reviewShell } from '../boards/review-shell.js';
import { sliceBoards } from '../assets/asset-info.js';
import { assetView } from '../assets/assets.js';
import { sliceEditor } from '../assets/slice-editor.js';
import { loadStorage } from '../releases/storage-usage.js';
import { projectLibrary } from '../project-library/library.js';
import { memberSettings } from '../settings/members.js';
import { confirmDelivery } from '../releases/confirm.js';
import { newProject } from '../project-library/new-project.js';
import { importDelivery } from '../imports/import-delivery.js';
import { watchImportJobs } from '../imports/job-status.js';
import { auth } from '../identity/login.js';
import { projectFiles } from '../project-files/files.js';
import { timeline } from '../releases/timeline.js';
import { avatar, projectPeople, roleBadges } from '../identity/avatars.js';
import { canRemoveRelease, removeReleaseButton } from '../releases/release-removal.js';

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
  cleanup = () => {},
  generation = 0;
const token = () => new URLSearchParams(location.hash.slice(1)).get('invite');
let stopJobs;
async function boot() {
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
  user = session.user;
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
    if (state.page === 'project' && state.project === job.pid && !$('#dialog').open)
      void loadDocs(
        fromHere || !state.doc || state.doc === job.result?.doc ? job.result : undefined
      );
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
  if (session.user?.id !== user.id) {
    location.reload();
    return;
  }
  const hadSettings = !!(user.admin || managedProjects().length);
  const previous = projects.find((p) => p.id === state.project);
  if (!(await loadProjects())) return;
  const current = projects.find((p) => p.id === state.project);
  if (
    (state.project &&
      (!current ||
        previous?.role !== current.role ||
        previous?.permissions.includes('invite') !== current.permissions.includes('invite'))) ||
    state.page === 'settings'
  )
    return applyLocation();
  if (state.page === 'project' || hadSettings !== !!(user.admin || managedProjects().length))
    render();
}
function navigate(pid, page = pid ? 'project' : 'library') {
  const url = new URL(location.href);
  for (const key of ['doc', 'version', 'tab', 'board', 'group']) url.searchParams.delete(key);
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
function applyLocation() {
  const query = new URLSearchParams(location.search),
    raw = query.get('project');
  const project = projects.find((p) => String(p.id) === raw);
  let page = query.get('settings') === 'members' ? 'settings' : project ? 'project' : 'library';
  if (query.get('dashboard') === 'storage') page = 'storage';
  if (
    (page === 'storage' && !user.admin) ||
    (raw !== null && !project) ||
    (page === 'settings' && !user.admin && !managedProjects().length)
  ) {
    window.history.replaceState(null, '', location.pathname);
    notice('当前账号无法访问此页面');
    page = 'library';
  }
  const pid = page === 'library' ? null : project?.id;
  if ($('#dialog').open) close();
  files?.destroy();
  files = settings = null;
  routeVersion++;
  generation++;
  Object.assign(state, { project: pid, page, doc: null, release: null, board: null, tab: 'board' });
  docs = [];
  groups = [];
  row = null;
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
    state.overview = !state.doc;
    state.board = Number(query.get('board')) || null;
    state.release = Number(query.get('version')) || null;
    if (['assets', 'compare', 'release'].includes(query.get('tab')))
      state.tab = query.get('tab') === 'compare' ? 'release' : query.get('tab');
    navigation.visit(pid);
    files = projectFiles(
      project,
      async (id, boardId) => {
        if (state.overview) return openDesign(id, boardId);
        state.doc = id;
        state.release = state.board = null;
        state.tab = 'board';
        await loadDocs();
        return !loadError && state.doc === id;
      },
      () =>
        importDelivery(project, null, loadDocs, undefined, {
          groups: groups.filter((g) => g.canDelete)
        }),
      loadDocs,
      (group) => {
        const url = new URL(location.href);
        url.searchParams.set('group', group ?? 'none');
        window.history.pushState(window.history.state, '', url);
        render();
      }
    );
  }
  render();
  if (page === 'library') navigation.restore(window.history.state?.library);
  else window.scrollTo(0, 0);
  if (page === 'project') return loadDocs();
}
async function openDesign(doc, board, version, clearGroup = false) {
  const url = new URL(location.href);
  if (clearGroup) url.searchParams.delete('group');
  for (const [key, value] of Object.entries({ doc, board, version, tab: null })) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  window.history.pushState(window.history.state, '', url);
  await applyLocation();
  return !loadError;
}
function rememberView(doc) {
  const url = new URL(location.href);
  const selection = {
    doc: doc?.id,
    version: row && row.id !== doc?.releases[0]?.id ? row.id : null,
    tab: state.tab === 'board' ? null : state.tab
  };
  for (const [key, value] of Object.entries(selection)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  window.history.replaceState(window.history.state, '', url);
}
async function loadDocs(result, retryMissingRelease = true) {
  const ticket = ++generation;
  try {
    const [list, groupList] = await Promise.all([
      api(
        `/projects/${state.project}/documents${state.overview || state.board ? '?canvas=1' : ''}`
      ),
      api(`/projects/${state.project}/groups`)
    ]);
    if (ticket !== generation) return;
    if (result?.doc) state.overview = false;
    const doc = state.overview
      ? null
      : (list.find((d) => d.id === (result?.doc ?? state.doc)) ?? list[0]);
    const release =
      doc?.releases.find((r) => r.id === (result?.id ?? state.release)) ?? doc?.releases[0];
    let current = null;
    if (release) {
      try {
        current = await api('/releases/' + release.id);
      } catch (error) {
        if (ticket !== generation) return;
        if (error.status === 404 && retryMissingRelease) return loadDocs(undefined, false);
        throw error;
      }
    }
    if (ticket !== generation) return;
    docs = list;
    groups = groupList;
    state.doc = doc?.id;
    state.release = release?.id;
    row = current;
    rememberView(doc);
    loadError = '';
  } catch (error) {
    if (ticket !== generation) return;
    docs = [];
    row = null;
    loadError = error.message;
    loadingDocs = false;
    render();
    if ([401, 403, 404].includes(error.status)) await refreshAccess();
    return;
  }
  loadingDocs = false;
  render(result?.selectedSlice);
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
function render(selectedSlice) {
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
    if (user.admin) nav.append(pageTab('storage', '数据大屏'));
    nav.append(button('信箱', () => nameInbox(boot, user.admin)));
    if (project) nav.append(button('返回项目', () => navigate(project.id)));
    inner.append(brand(), nav, profile());
    top.append(inner);
    root.append(top, dashboard ? storageDashboard() : inSettings ? settings : navigation.panel);
    return;
  }
  const app = el('div', null, 'shell'),
    side = el('aside', null, 'sidebar'),
    main = el('div', null, 'workspace');
  root.append(app);
  app.append(side, main);
  const projectLabel = navigation.projectLabel(project);
  const overview = state.overview;
  if (overview) app.classList.add('canvas-shell');
  if (new URLSearchParams(location.search).has('board') && row && doc) {
    const board = row.items.find((item) => item.kind === 'board' && item.id === state.board);
    if (board) {
      cleanup = reviewShell(root, { project, docs, groups, doc, board, row, user, openDesign });
      return;
    }
  }
  const context = el('div', null, 'project-rail-context');
  const back = button('项目库', () => navigate(null), 'project-rail-back');
  back.setAttribute('aria-label', '返回项目库');
  back.title = '返回项目库';
  const name = el('h2', projectLabel, 'project-rail-title');
  name.setAttribute('aria-label', '当前项目');
  name.title = projectLabel;
  context.append(back, name);
  const host = el('div', null, 'file-host');
  side.append(brand(), context, host, profile(project));
  files.mount(host, loadingDocs ? null : docs, groups, doc, overview);
  const header = el('header', null, 'topbar project-bar'),
    crumb = el('span', '设计工作台　 /　 ' + projectLabel, 'crumb');
  const headerMeta = el('div', null, 'project-header-meta');
  headerMeta.append(projectPeople(project, user.admin ? refreshAccess : undefined));
  if (!overview) headerMeta.prepend(button('项目画布', () => openDesign(null)));
  headerMeta.append(button('信箱', () => nameInbox(boot, user.admin)));
  if (canManage) headerMeta.append(settingsButton());
  header.append(crumb, headerMeta);
  main.append(header);
  const mobile = el('div', null, 'mobile-project-tools');
  mobile.append(
    button('返回项目库', () => navigate(null)),
    files.trigger
  );
  main.append(mobile);
  const content = el('div', null, 'content');
  main.append(content);
  if (loadingDocs || loadError) {
    const status = el('p', loadError || '正在加载设计文件…', 'muted');
    status.setAttribute('role', 'status');
    content.append(status);
    if (loadError) content.append(button('重试', loadDocs));
    return;
  }
  if (!doc) {
    if (overview && docs.length) {
      cleanup = projectCanvas(content, docs, groups, openDesign);
      return;
    }
    const empty = el('section', null, 'welcome');
    empty.append(
      el('span', '设计文件', 'eyebrow'),
      el('h1', '项目还没有可查看的交付'),
      el(
        'p',
        perms.includes('upload')
          ? '导入 Photoshop 导出的画板、图层和切图，开始第一版交付。'
          : '确认后的设计交付会显示在这里。',
        'muted'
      )
    );
    if (perms.includes('upload'))
      empty.append(
        button(
          '新增设计文件',
          () =>
            importDelivery(project, null, loadDocs, undefined, {
              groups: groups.filter((g) => g.canDelete)
            }),
          'primary'
        )
      );
    content.append(empty);
    return;
  }
  const heading = el('section', null, 'file-heading'),
    title = el('div'),
    actions = el('div', null, 'heading-actions');
  title.className = 'file-heading-title';
  title.append(el('h1', doc.name));
  if (doc.creatorName)
    title.append(
      el('small', `文件创建人 · ${signature(doc.creatorName, doc.creatorRemoved)}`, 'muted')
    );
  heading.append(title, actions);
  content.append(heading);
  if (!row) {
    content.append(el('p', '此设计文件暂无交付版本。', 'empty'));
    if (doc.canEdit)
      actions.append(button('为此文件导入新版', () => importDelivery(project, doc, loadDocs)));
    return;
  }
  let version,
    prepareSelection,
    selectionRequest = 0;
  async function pickRelease(id) {
    if (!prepareSelection) return loadDocs({ doc: doc.id, id });
    const request = ++selectionRequest,
      viewGeneration = generation;
    const current = () =>
      request === selectionRequest &&
      generation === viewGeneration &&
      body.isConnected &&
      state.doc === doc.id;
    version.value = row.id;
    if (id === row.id) return;
    try {
      const next = await api('/releases/' + id);
      if (!current()) return;
      const summary = doc.releases.find((r) => r.id === id);
      if (
        !summary ||
        ['parentNumber', 'confirmed', 'revision'].some((key) => summary[key] !== next[key])
      )
        return loadDocs({ doc: doc.id, id });
      const apply = await prepareSelection(next);
      if (!current()) return;
      row = next;
      state.release = next.id;
      apply();
      updateHeading();
      rememberView(doc);
    } catch (error) {
      if (!current()) return;
      if ([401, 403, 404].includes(error.status)) return loadDocs();
      throw error;
    }
  }
  function updateHeading() {
    actions.replaceChildren();
    title.querySelector('.release-meta')?.remove();
    version = select(
      doc.releases.map((r) => [r.id, `交付 V${r.number} · ${r.confirmed ? '已确认' : '草稿'}`]),
      row.id
    );
    version.setAttribute('aria-label', '交付版本');
    version.onchange = handle(() => {
      if (state.tab === 'release') return pickRelease(Number(version.value));
      state.release = Number(version.value);
      if (state.tab === 'assets') {
        body.replaceChildren(el('p', '正在读取所选版本的切图…', 'slice-empty'));
      }
      return loadDocs();
    });
    if (state.tab !== 'assets') actions.append(version);
    const pending = doc.releases.find((release) => !release.confirmed);
    const canCreate = doc.canEdit && !pending;
    const latest = doc.releases[0];
    if (
      !row.confirmed &&
      doc.canEdit &&
      (perms.includes('invite') || row.author === user.id) &&
      !doc.releases.some((release) => release.parentNumber === row.number)
    )
      actions.append(
        button(`编辑 V${row.number} 草稿`, () =>
          importDelivery(project, doc, loadDocs, row, { editDraft: true })
        )
      );
    if (canCreate)
      actions.append(
        button(row.id === latest.id ? '为此文件导入新版' : `基于 V${row.number} 导入新版`, () =>
          importDelivery(project, doc, loadDocs, row)
        )
      );
    if (pending && row.id !== pending.id)
      actions.append(button(`查看 V${pending.number} 待确认草稿`, () => pickRelease(pending.id)));
    else if (row.id !== latest.id)
      actions.append(button(`返回最新版 V${latest.number}`, () => pickRelease(latest.id)));
    if (doc.canEdit && perms.includes('confirm') && row.id === pending?.id)
      actions.append(
        button(`确认交付 V${row.number}`, () => confirmDelivery(row, doc.name, loadDocs), 'primary')
      );
    if (!row.confirmed && canRemoveRelease(user, row, project)) {
      const more = el('button', '···', 'release-more');
      more.type = 'button';
      more.title = '更多草稿操作';
      more.setAttribute('aria-label', more.title);
      const menu = actionMenu(more, 'draft-actions');
      const remove = removeReleaseButton(row, loadDocs, `删除 V${row.number} 草稿`);
      remove.addEventListener('click', () => menu.hidePopover(), { capture: true });
      menu.append(remove);
      actions.append(more, menu);
    }
    if (
      state.tab !== 'assets' &&
      row.confirmed &&
      perms.includes('slice') &&
      row.items.some((item) => item.kind === 'slice' && !item.hidden)
    )
      actions.append(
        link(
          `下载交付 V${row.number} 切图包`,
          apiUrl(`/releases/${row.id}/slices.zip`),
          'button primary'
        )
      );
    const meta = el('div', null, 'release-meta');
    meta.append(
      el(
        'span',
        row.confirmed ? '● 已确认交付' : '● 草稿待确认',
        row.confirmed ? 'status released' : 'status draft'
      ),
      el(
        'span',
        `${row.id === doc.releases[0].id ? '当前最新版' : '历史版本'} V${row.number}　${signature(row.authorName, row.authorRemoved)}　${time(row.created)}`
      ),
      el('strong', row.note)
    );
    if (row.sourceNumber && row.parentNumber !== 0)
      meta.append(el('span', `源自 V${row.sourceNumber}`, 'lineage'));
    title.insertBefore(meta, title.children[1] ?? null);
  }
  updateHeading();
  const tabs = el('div', null, 'tabs');
  content.append(tabs);
  for (const [key, label] of [
    ['board', '画板检查'],
    ['assets', '素材库'],
    ['release', '交付记录']
  ])
    tabs.append(
      button(
        label,
        () => {
          state.tab = key;
          rememberView(doc);
          render();
        },
        state.tab === key ? 'active' : ''
      )
    );
  const body = el('section', null, 'tab-body');
  content.append(body);
  const canEditSlice =
    doc.canEdit &&
    row.id === doc.releases[0].id &&
    (row.confirmed
      ? !doc.releases.some((r) => !r.confirmed)
      : project.role === 'owner' || row.author === user.id);
  const openSlice = canEditSlice
    ? (item, draw) =>
        sliceEditor(
          row,
          item,
          (result, selectedSlice) => {
            if (body.isConnected) return loadDocs({ ...result, selectedSlice });
          },
          draw
        )
    : null;
  if (state.tab === 'board') {
    const boards = sliceBoards(row.items),
      board = boards.find((i) => i.id === state.board) ?? boards[0];
    state.board = board?.id;
    cleanup = boardView(
      body,
      row,
      perms,
      boards,
      board,
      user.id,
      (id) => {
        state.board = id;
        render();
      },
      openSlice,
      selectedSlice
    );
  }
  if (state.tab === 'assets') {
    const inspectSlice = (item) => {
      const board =
        item.kind === 'board'
          ? item
          : row.items.find((b) => b.kind === 'board' && b.key === item.board);
      if (!board) {
        modal(item.name).append(
          sliceEditor(
            row,
            item,
            async (result) => {
              close();
              await loadDocs(result);
            },
            () => {}
          )
        );
        return;
      }
      state.board = board.id;
      state.tab = 'board';
      rememberView(doc);
      render(item.id);
    };
    assetView(body, row, perms, version, canEditSlice ? inspectSlice : null, user.id);
  }
  if (state.tab === 'release') {
    prepareSelection = timeline(body, doc, row, user, project, pickRelease, loadDocs);
    loadStorage(body, doc.id);
  }
}
function openWorkspace() {
  root.replaceChildren(el('p', '正在打开工作台…', 'empty'));
  boot().catch((e) =>
    root.replaceChildren(el('p', e.message, 'empty'), button('重试', openWorkspace))
  );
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
const checkAccess = handle(() => {
  if (document.visibilityState === 'visible') return refreshAccess();
});
window.addEventListener('focus', checkAccess);
document.addEventListener('visibilitychange', checkAccess);
window.setInterval(checkAccess, 30000);
openWorkspace();
