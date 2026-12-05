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
import { newProject, invite, importDelivery, updateAsset } from './actions.js';
import { members } from './members.js';
import { inviteToWorkspace, registerWorkspaceAccount } from './workspace-invites.js';
import { projectNavigation } from './project-navigation.js';
import { boardPacks } from './packs.js';
import { boardView } from './board.js';
import { assetView, compare, summary, history } from './assets.js';

const root = $('#app'),
  state = {
    project: Number(new URLSearchParams(location.search).get('project')) || null,
    doc: null,
    release: null,
    board: null,
    tab: 'board'
  };
let user,
  navigation,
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
  cleanup();
  navigation?.destroy();
  navigation = null;
  generation++;
  catalogRequest = null;
  const session = await api('/session');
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
    return auth(session, invitation);
  }
  if (!user) return auth(session);
  navigation = projectNavigation(user.id, refreshAccess, resetProject);
  await loadProjects();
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
      Object.assign(state, {
        project: joined.project,
        doc: null,
        release: null,
        board: null,
        tab: 'board'
      });
      window.history.replaceState(null, '', location.pathname + location.search);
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
async function loadProjects(pid, refreshOnly = false) {
  const owner = navigation;
  const request = (catalogRequest ??= api('/projects'));
  let list;
  try {
    list = await request;
  } finally {
    if (catalogRequest === request) catalogRequest = null;
  }
  if (!owner || owner !== navigation) return;
  const changed = JSON.stringify(projects) !== JSON.stringify(list);
  const previous = projects.find((p) => p.id === state.project);
  projects = list;
  const next = projects.find((p) => p.id === (pid ?? state.project)) ?? projects[0];
  if (!refreshOnly || next?.id !== state.project || previous?.role !== next?.role) {
    if ($('#dialog').open) close();
    return resetProject(next?.id);
  }
  if (changed) navigation.update(projects, state.project);
}
async function refreshAccess() {
  const owner = navigation;
  if (!owner) return;
  const session = await api('/session');
  if (owner !== navigation) return;
  if (session.user?.id !== user.id) {
    location.reload();
    return;
  }
  await loadProjects(undefined, true);
}
function rememberProject() {
  const url = new URL(location.href);
  if (state.project) url.searchParams.set('project', state.project);
  else url.searchParams.delete('project');
  window.history.replaceState(null, '', url);
}
async function loadDocs(result, retryMissingRelease = true) {
  const ticket = ++generation;
  try {
    const list = state.project ? await api(`/projects/${state.project}/documents`) : [];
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
function resetProject(pid) {
  Object.assign(state, { project: pid, doc: null, release: null, board: null, tab: 'board' });
  docs = [];
  row = null;
  loadError = '';
  loadingDocs = !!pid;
  navigation.visit(pid);
  navigation.update(projects, pid);
  rememberProject();
  render();
  return loadDocs();
}
function render() {
  const returnFocus = document.activeElement === navigation.trigger;
  cleanup();
  cleanup = () => {};
  root.replaceChildren();
  const project = projects.find((p) => p.id === state.project),
    doc = docs.find((d) => d.id === state.doc),
    perms = project?.permissions ?? [];
  const app = el('div', null, 'shell'),
    side = el('aside', null, 'sidebar'),
    main = el('div', null, 'workspace');
  app.append(side, main);
  root.append(app);
  side.append(brand(), el('p', '工作空间', 'rail-label'));
  if (project) side.append(navigation.trigger);
  if (returnFocus) navigation.trigger.focus();
  if (user.admin) side.append(button('＋ 新建项目', () => newProject(loadProjects), 'rail-action'));
  if (user.admin) side.append(button('邀请注册工作台', inviteToWorkspace, 'rail-action'));
  side.append(el('p', '设计文件', 'rail-label'));
  const nav = el('nav');
  side.append(nav);
  for (const d of docs)
    nav.append(
      button(
        d.name,
        () => {
          Object.assign(state, { doc: d.id, release: null, board: null, tab: 'board' });
          return loadDocs();
        },
        'doc-link' + (d.id === state.doc ? ' selected' : '')
      )
    );
  if (perms.includes('upload'))
    side.append(
      button('＋ 新增设计文件', () => importDelivery(project, null, loadDocs), 'rail-action')
    );
  const profile = el('footer');
  profile.append(
    el('b', user.name.slice(0, 1), 'avatar'),
    el('span', `${user.name} · ${roleName[project?.role] ?? (user.admin ? '管理员' : '暂无项目')}`),
    button(
      '退出',
      async () => {
        await api('/logout', {});
        location.reload();
      },
      'exit'
    )
  );
  side.append(profile);
  const header = el('header', null, 'topbar');
  header.append(el('span', '设计工作台　 /　 ' + (project?.name || '项目'), 'crumb'));
  if (perms.includes('invite'))
    header.append(
      button('成员管理', () => members(project.id)),
      button('邀请成员', () => invite(project.id))
    );
  main.append(header);
  const content = el('div', null, 'content');
  main.append(content);
  if (loadingDocs || loadError) {
    const status = el('p', loadError || '正在加载设计文件…', 'muted');
    status.setAttribute('role', 'status');
    content.append(status);
    if (loadError) content.append(button('重试', () => loadProjects(state.project)));
    return;
  }
  if (!project || !doc) {
    const empty = el('section', null, 'welcome');
    empty.append(
      el('span', project ? '设计文件' : '工作空间', 'eyebrow'),
      el(
        'h1',
        project ? '项目还没有可查看的交付' : user.admin ? '创建第一个项目' : '暂无可访问的项目'
      ),
      el(
        'p',
        project
          ? perms.includes('upload')
            ? '导入 Photoshop 导出的画板、图层和切图，开始第一版交付。'
            : '确认后的设计交付会显示在这里。'
          : user.admin
            ? '项目用于管理设计文件、版本和成员权限。'
            : '请联系项目管理员添加你的账号，也可以通过项目邀请链接加入。',
        'muted'
      )
    );
    if (!project && user.admin)
      empty.append(button('新建项目', () => newProject(loadProjects), 'primary'));
    if (project && perms.includes('upload'))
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
  boot().catch((e) => root.replaceChildren(el('p', e.message, 'empty')));
}
window.addEventListener('hashchange', openWorkspace);
const checkAccess = handle(() => {
  if (document.visibilityState === 'visible') return refreshAccess();
});
window.addEventListener('focus', checkAccess);
document.addEventListener('visibilitychange', checkAccess);
window.setInterval(checkAccess, 30000);
openWorkspace();
