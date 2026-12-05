import {
  $,
  api,
  el,
  notice,
  handle,
  button,
  link,
  select,
  close,
  time,
  brand
} from '../shared/ui.js';
import { roleName } from '../identity/roles.js';
import { boardView } from '../boards/board.js';
import { assetView, history } from '../assets/assets.js';
import { compare } from '../releases/comparison.js';
import { projectNavigation } from '../project-library/project-navigation.js';
import { members } from '../settings/members.js';
import { inviteToWorkspace } from '../settings/workspace-invites.js';
import { confirmDelivery } from '../releases/confirm.js';
import { boardPacks } from '../releases/packs.js';
import { newProject } from '../project-library/new-project.js';
import { invite } from '../settings/invite.js';
import { importDelivery } from '../imports/import-delivery.js';
import { updateAsset } from '../assets/update-asset.js';
import { auth } from '../identity/login.js';
import { fileNavigation } from '../project-files/sidebar.js';
import { timeline } from '../releases/timeline.js';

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
  if (registrationToken) return auth({ root, session, registrationToken, user, state, boot });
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
    return auth({ root, session, invitation, user, state, boot, inviteToken: t });
  }
  if (!user) return auth({ root, session, user, state, boot });
  navigation = projectNavigation(user.id, refreshAccess, resetProject);
  await loadProjects();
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
  fileNavigation(side, docs, state, perms, project, loadDocs);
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
  if (state.tab === 'release')
    timeline(
      body,
      doc,
      row,
      user,
      (id) => {
        state.release = id;
        return loadDocs();
      },
      loadDocs
    );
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
