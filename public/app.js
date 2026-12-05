import {
  $,
  api,
  el,
  input,
  form,
  field,
  button,
  brand,
  roleName,
  select,
  notice,
  time,
  link,
  modal,
  close,
  handle
} from './ui.js';
import { confirmDelivery } from './confirm.js';
import { removeReleaseButton } from './release-removal.js';
import { newProject, importDelivery, updateAsset } from './actions.js';
import { memberSettings } from './settings/members.js';
import { registerWorkspaceAccount } from './workspace-invites.js';
import { projectLibrary, ownerLabel } from './project-library/library.js';
import { projectFiles } from './project-files/files.js';
import { boardPacks } from './packs.js';
import { boardView } from './board.js';
import { assetView, compare, summary, history } from './assets.js';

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
async function boot() {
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
  if (registrationToken) return auth(session, null, registrationToken);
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
    if (route === routeVersion) return auth(session, invitation);
    return;
  }
  if (!user) return auth(session);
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
function auth(session, invitation, registrationToken) {
  root.replaceChildren();
  const wrap = el('div', null, 'auth-wrap'),
    poster = el('section', null, 'auth-poster'),
    panel = el('div', null, 'auth-panel');
  poster.append(brand(), el('h1', '设计交付\n工作台'), el('p', '画板预览 / 图层标注 / 版本交付'));
  const illustration = el('div', null, 'auth-illustration');
  illustration.setAttribute('aria-hidden', 'true');
  poster.append(illustration);
  wrap.append(poster, panel);
  root.append(wrap);
  if (registrationToken) return registerWorkspaceAccount(panel, registrationToken, user, boot);
  const title = invitation
    ? '加入 ' + invitation.name
    : session.setup
      ? '创建管理员账号'
      : '登录工作台';
  panel.append(
    el('h2', title),
    el(
      'p',
      invitation
        ? `项目权限 · ${roleName[invitation.role]}`
        : session.setup
          ? '首次启动，请设置此工作台的管理员账号。'
          : '使用你的项目账号继续。',
      'muted'
    )
  );
  const enter = async (data) => {
    if (invitation) {
      const joined = await api('/invites/' + token() + '/accept', data);
      window.history.replaceState(null, '', location.pathname + '?project=' + joined.project);
    } else await api(session.setup ? '/setup' : '/login', data);
    await boot();
  };
  if (invitation && user) {
    panel.append(button(`以 ${user.name} 加入`, () => enter({}), 'primary'));
    return;
  }
  const name = input('name'),
    password = input('password', 'password');
  name.required = password.required = true;
  name.autocomplete = 'username';
  password.autocomplete = invitation || session.setup ? 'new-password' : 'current-password';
  if (invitation || session.setup) {
    password.minLength = 10;
    password.placeholder = '至少 10 个字符';
  }
  form(panel, invitation ? '设置密码并加入' : session.setup ? '建立工作台' : '登录', (v) =>
    enter(Object.fromEntries(v))
  )(field('账号', name), field('密码', password));
  if (invitation)
    panel.append(
      button(
        '使用已有账号加入',
        () => {
          const body = modal('登录已有账号'),
            n = input('name'),
            p = input('password', 'password');
          n.required = p.required = true;
          form(body, '登录并加入', async (v) => {
            await api('/login', Object.fromEntries(v));
            close();
            await enter({});
          })(field('账号', n), field('密码', p));
        },
        'text-link'
      )
    );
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
  if ((state.project && (!current || previous?.role !== current.role)) || state.page === 'settings')
    return applyLocation();
  if (state.page === 'project' || hadSettings !== !!(user.admin || managedProjects().length))
    render();
}
function navigate(pid, page = pid ? 'project' : 'library') {
  const url = new URL(location.href);
  if (pid) url.searchParams.set('project', pid);
  else url.searchParams.delete('project');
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
  if (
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
    settings = memberSettings(user, managedProjects(), pid, navigation.projectLabel);
  if (page === 'project') {
    navigation.visit(pid);
    files = projectFiles(
      project,
      async (id) => {
        state.doc = id;
        state.release = state.board = null;
        state.tab = 'board';
        await loadDocs();
        return !loadError && state.doc === id;
      },
      () => importDelivery(project, null, loadDocs),
      loadDocs
    );
  }
  render();
  if (page === 'library') navigation.restore(window.history.state?.library);
  else window.scrollTo(0, 0);
  if (page === 'project') return loadDocs();
}
async function loadDocs(result, retryMissingRelease = true) {
  const ticket = ++generation;
  try {
    const [list, groupList] = await Promise.all([
      api(`/projects/${state.project}/documents`),
      api(`/projects/${state.project}/groups`)
    ]);
    if (ticket !== generation) return;
    const doc = list.find((d) => d.id === (result?.doc ?? state.doc)) ?? list[0];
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
  render();
}
function profile(project) {
  const footer = el('footer', null, 'account-bar');
  footer.append(
    el(
      'span',
      `${user.name} · ${roleName[project?.role] ?? (user.admin ? '管理员' : projects.length ? '工作台成员' : '暂无项目')}`
    ),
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
function render() {
  cleanup();
  cleanup = () => {};
  root.replaceChildren();
  const project = projects.find((p) => p.id === state.project),
    doc = docs.find((d) => d.id === state.doc),
    perms = project?.permissions ?? [];
  const canManage = user.admin || managedProjects().length;
  if (state.page !== 'project') {
    const top = el('header', null, 'workspace-bar');
    top.append(brand());
    const actions = el('div', null, 'shell-actions');
    if (state.page === 'settings') {
      actions.append(button('项目库', () => navigate(null)));
      if (project) actions.append(button('返回项目', () => navigate(project.id)));
    } else if (canManage) actions.append(settingsButton());
    actions.append(profile());
    top.append(actions);
    root.append(top, state.page === 'settings' ? settings : navigation.panel);
    return;
  }
  const app = el('div', null, 'shell'),
    side = el('aside', null, 'sidebar'),
    main = el('div', null, 'workspace');
  root.append(app);
  app.append(side, main);
  const projectLabel = navigation.projectLabel(project);
  const name = el('h2', projectLabel, 'project-rail-title');
  name.setAttribute('aria-label', '当前项目');
  const host = el('div', null, 'file-host');
  side.append(
    brand(),
    button('返回项目库', () => navigate(null)),
    name,
    host,
    profile(project)
  );
  files.mount(host, loadingDocs ? null : docs, groups, doc);
  const header = el('header', null, 'topbar project-bar'),
    crumb = el('span', '设计工作台　 /　 ' + projectLabel, 'crumb');
  const headerMeta = el('div', null, 'project-header-meta');
  headerMeta.append(el('span', '项目' + ownerLabel(project), 'header-owner'));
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
        button('新增设计文件', () => importDelivery(project, null, loadDocs), 'primary')
      );
    content.append(empty);
    return;
  }
  const heading = el('section', null, 'file-heading'),
    title = el('div'),
    actions = el('div', null, 'heading-actions');
  title.append(el('span', '设计交付', 'eyebrow'), el('h1', doc.name));
  heading.append(title, actions);
  content.append(heading);
  if (!row) {
    content.append(el('p', '此设计文件暂无交付版本。', 'empty'));
    if (perms.includes('upload'))
      actions.append(button('为此文件导入新版', () => importDelivery(project, doc, loadDocs)));
    return;
  }
  const version = select(
    doc.releases.map((r) => [r.id, `交付 V${r.number} · ${r.confirmed ? '已确认' : '草稿'}`]),
    row.id
  );
  version.setAttribute('aria-label', '交付版本');
  version.onchange = handle(() => {
    state.release = Number(version.value);
    return loadDocs();
  });
  actions.append(version);
  if (perms.includes('upload'))
    if (row.id === doc.releases[0].id)
      actions.append(button('为此文件导入新版', () => importDelivery(project, doc, loadDocs)));
    else
      actions.append(
        button(`返回最新版 V${doc.releases[0].number}`, () =>
          loadDocs({ doc: doc.id, id: doc.releases[0].id })
        )
      );
  if (!row.confirmed && perms.includes('confirm') && row.id === doc.releases[0].id)
    actions.append(button('确认交付', () => confirmDelivery(row, loadDocs), 'primary'));
  if (row.confirmed && perms.includes('slice') && row.items.some((item) => item.kind === 'slice'))
    actions.append(
      link(`下载交付 V${row.number} 切图包`, `/api/releases/${row.id}/slices.zip`, 'button primary')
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
      `${row.id === doc.releases[0].id ? '当前最新版' : '历史版本'} V${row.number}　${row.authorName}　${time(row.created)}`
    ),
    el('strong', row.note)
  );
  content.append(meta);
  const tabs = el('div', null, 'tabs');
  content.append(tabs);
  for (const [key, label] of [
    ['board', '画板检查'],
    ['assets', '素材库'],
    ['compare', '版本对比'],
    ['release', '交付记录']
  ])
    tabs.append(
      button(
        label,
        () => {
          state.tab = key;
          render();
        },
        state.tab === key ? 'active' : ''
      )
    );
  const body = el('section', null, 'tab-body');
  content.append(body);
  if (state.tab === 'board') {
    const boards = row.items.filter((i) => i.kind === 'board'),
      board = boards.find((i) => i.id === state.board) ?? boards[0];
    state.board = board?.id;
    cleanup = boardView(body, row, perms, board, (id) => {
      state.board = id;
      render();
    });
    if (board) {
      const thumb = el('div', null, 'board-strip');
      thumb.append(
        el('span', `${boards.length} 个画板`, 'muted'),
        button('画板版本', () => history(row, board, perms))
      );
      if (perms.includes('upload') && row.id === doc.releases[0].id)
        thumb.append(button('更新画板', () => updateAsset(doc, row, board, loadDocs)));
      if (perms.includes('slice'))
        thumb.append(
          link('导出 Unity 布局', `/api/releases/${row.id}/boards/${board.id}/unity.zip`)
        );
      boardPacks(thumb, row, board, perms, row.id === doc.releases[0].id, loadDocs);
      body.append(thumb);
    }
  }
  if (state.tab === 'assets') assetView(body, row, doc, perms, loadDocs);
  if (state.tab === 'compare') compare(body, doc, row).catch((e) => notice(e.message));
  if (state.tab === 'release') {
    summary(body, row);
    const log = el('section', null, 'log');
    log.append(el('h3', '交付时间线'));
    for (const r of doc.releases) {
      const line = el('article', null, 'history-line');
      line.append(
        button(`V${r.number} · ${r.note}`, () => {
          state.release = r.id;
          return loadDocs();
        }),
        el(
          'p',
          `${r.authorName} · ${time(r.created)} · ${r.confirmed ? '由 ' + r.confirmerName + ' 于 ' + time(r.confirmed) + ' 确认' : '草稿'}`,
          'muted'
        )
      );
      if (user.admin) line.append(removeReleaseButton(r, loadDocs));
      log.append(line);
    }
    body.append(log);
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
