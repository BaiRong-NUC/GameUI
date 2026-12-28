import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { boardMoveFixture } from './scope-fixture.js';
import { service } from './service.js';

async function setupCanvas(t) {
  const data = await mkdtemp(path.join(os.tmpdir(), 'gameui-canvas-boards-'));
  const server = service(data);
  t.after(async () => {
    await server.stop();
    await rm(data, { recursive: true, force: true });
  });
  await server.start();
  const cookies = new Map();
  async function api(user, method, route, body, status = 200) {
    const headers = cookies.has(user) ? { cookie: cookies.get(user) } : {};
    if (body !== undefined && !(body instanceof FormData)) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await fetch(server.url + '/api' + route, { method, headers, body });
    if (response.status !== status)
      assert.fail(
        `${method} ${route} (${user}) expected ${status}, got ${response.status}: ${await response.text()}`
      );
    if (response.headers.has('set-cookie'))
      cookies.set(user, response.headers.get('set-cookie').split(';')[0]);
    return response.headers.get('content-type')?.includes('application/json')
      ? response.json()
      : Buffer.from(await response.arrayBuffer());
  }
  const get = (route, user = 'root') => api(user, 'GET', route);
  const post = (route, body, status, user = 'root') => api(user, 'POST', route, body, status);
  const password = 'canvas-boards-test';
  await post('/setup', { name: 'root', password });
  const { id: pid } = await post('/projects', { name: '画布' }, 201);
  const project = `/projects/${pid}`;
  const other = '/projects/' + (await post('/projects', { name: '另一个项目' }, 201)).id;
  for (const role of ['designer', 'viewer']) {
    const { token } = await post('/workspace-invites', {}, 201);
    const { id } = await post(
      `/workspace-invites/${token}/accept`,
      { name: role, password },
      201,
      role
    );
    await post(project + '/members', { uid: id, role }, 201);
  }
  const { pack, original, moved } = await boardMoveFixture();
  const both = pack(['A', 'B'], 'B', original, 'full');
  const upload = async (bytes, fields = {}, route = project, user = 'root') => {
    const form = new FormData();
    form.set('archive', new Blob([bytes]), '两板.zip');
    form.set('note', '交付');
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return post(route + '/import', form, 200, user);
  };
  const confirm = (id) => post(`/releases/${id}/confirm`, {});
  const group = async (name, user = 'root', route = project) =>
    (await post(route + '/groups', { name }, 201, user)).id;
  const docs = (user = 'root', route = project) => get(route + '/documents?canvas=1', user);
  const doc = async (id, user) => (await docs(user)).find((d) => d.id === id);
  const edit = (body, status, user = 'root') =>
    api(user, 'PUT', project + '/canvas-boards', body, status);
  const restore = (undoToken, status = 200, user = 'root') =>
    edit({ action: 'restore', undoToken }, status, user);
  const board = async (docId, id) => (await doc(docId)).boards.find((item) => item.id === id);
  const change = () => get(`/changes?project=${pid}`);
  return {
    data,
    server,
    cookies,
    api,
    get,
    post,
    pid,
    project,
    other,
    pack,
    moved,
    both,
    upload,
    confirm,
    group,
    docs,
    doc,
    edit,
    restore,
    board,
    change
  };
}

test('画板排序只检查被拖动画板的编辑权，按项目和所在分组独立保存，对全员可见', async (t) => {
  const { server, api, project, other, group, both, upload, doc, edit, change } =
    await setupCanvas(t);
  const mine = await group('美术创建', 'designer');
  const shared = await group('管理员创建');
  const first = await upload(both, { groupId: mine }, project, 'designer');
  const second = await upload(both, { groupId: shared });
  const foreign = await upload(both, {}, other);
  const [a, b] = (await doc(first.doc)).boards;
  const [c, d] = (await doc(second.doc)).boards;
  for (const groupId of [shared, null]) await edit({ action: 'add', ids: [a.id, b.id], groupId });
  const move = (body, status = 200, user = 'designer') =>
    api(user, 'PUT', project + '/board-order', body, status);
  const command = { groupId: shared, id: a.id, targetId: d.id, after: true };
  await move(command, 403, 'viewer');
  await move({ ...command, id: c.id }, 403);
  await move({ ...command, targetId: a.id }, 400);
  await move({ ...command, groupId: mine }, 409);
  const [foreignDoc] = await api('root', 'GET', other + '/documents?canvas=1');
  assert.equal(foreignDoc.id, foreign.doc);
  await move({ ...command, groupId: null, targetId: foreignDoc.boards[0].id }, 409, 'root');

  const before = await change();
  assert.deepEqual((await move(command)).ids, [b.id, c.id, d.id, a.id]);
  assert.notEqual((await change()).content, before.content);
  assert.deepEqual((await move(command)).ids, [b.id, c.id, d.id, a.id]);
  await move({ ...command, groupId: null, targetId: b.id });
  await edit({ action: 'rename', ids: [a.id], name: '已改名' }, 200, 'designer');
  await server.stop();
  await server.start();
  for (const user of ['root', 'designer', 'viewer']) {
    const [one, two] = (await doc(first.doc, user)).boards;
    assert.deepEqual(one.orderByGroup, { [shared]: 3, none: 1 });
    assert.deepEqual(two.orderByGroup, { [shared]: 0, none: 0 });
    assert.deepEqual(one.groupIds, [mine, null, shared]);
    assert.equal(one.name, '已改名');
  }
  await edit({ action: 'move', ids: [d.id], groupId: null });
  await move(command, 409);
  assert.equal((await doc(first.doc)).boards[0].orderByGroup[shared], 3);
});

test('未分组文件的美术创建人将画板移入分组后仍能移动、批量排列和撤回', async (t) => {
  const { api, project, group, both, upload, doc, edit, board } = await setupCanvas(t);
  const folder = await group('活动', 'designer');
  const loose = await upload(both, {}, project, 'designer');
  const grouped = await upload(both, { groupId: folder }, project, 'designer');
  const other = await upload(both);
  const [a, b] = (await doc(loose.doc)).boards;
  const [c] = (await doc(grouped.doc)).boards;
  const [foreign] = (await doc(other.doc)).boards;
  await edit({ action: 'move', ids: [a.id], groupId: folder }, 200, 'designer');
  await edit({ action: 'move', ids: [foreign.id], groupId: folder });
  const design = await doc(loose.doc, 'designer');
  assert.equal(design.groupId, null);
  assert.deepEqual(
    design.boards.map((item) => item.groupIds),
    [[folder], [null]]
  );
  assert.ok(design.canArrange && design.boards.every((item) => item.canEdit));
  assert.equal((await doc(other.doc, 'designer')).canArrange, false);
  const position = `/releases/${loose.id}/boards/${a.id}/position`;
  await api('viewer', 'PUT', position, { x: 10, y: 20 }, 403);
  await api('designer', 'PUT', position, { x: 10, y: 20 });
  const batch = (positions, status = 200) =>
    api('designer', 'PUT', project + '/board-positions', { positions }, status);
  const moved = { release: loose.id, id: a.id, x: 30, y: 40 };
  await batch([moved, { release: other.id, id: foreign.id, x: 50, y: 60 }], 403);
  assert.equal((await board(loose.doc, a.id)).x, 10);
  await batch([moved, { ...moved, id: b.id }, { ...moved, release: grouped.id, id: c.id }]);
  await batch([{ ...moved, x: 10, y: 20, expected: { x: 30, y: 40 } }]);
  assert.equal((await board(loose.doc, a.id)).x, 10);
});

test('画布会话隔离、刷新续期和离开时回收草稿独占文件', async (t) => {
  const { get, post, project, upload, both, doc, edit, restore, data } = await setupCanvas(t);
  const open = async () => {
    const page = { id: randomBytes(32).toString('hex'), generation: 1 };
    await post(project + '/canvas-undo', { action: 'open', page });
    return page;
  };
  const first = await open(),
    other = await open();
  const control = (page, action, status, user) =>
    post(project + '/canvas-undo', { page, action }, status, user);
  const draft = await upload(both);
  const [a, b] = (await doc(draft.doc)).boards;
  const deleted = await edit({ action: 'delete', ids: [a.id], page: first });
  const second = await edit({ action: 'delete', ids: [b.id], page: other });
  await control(first, 'pause');
  using db = new DatabaseSync(path.join(data, 'studio.sqlite'));
  const closing = db.prepare('SELECT expires FROM canvas_undo_pages WHERE closing=1').get();
  assert.ok(closing.expires > Date.now() + 55_000 && closing.expires <= Date.now() + 60_000);
  await control(first, 'heartbeat', 409);
  const refreshed = { ...first, generation: 2 };
  await control(refreshed, 'resume');
  await control(first, 'pause', 409);
  await control(refreshed, 'leave', 409, 'viewer');
  const hashes = db
    .prepare('SELECT DISTINCT hash FROM versions')
    .all()
    .map((row) => row.hash);
  await control(refreshed, 'leave');
  await restore(deleted.undoToken, 409);
  assert.deepEqual(
    (await get(`/releases/${draft.id}`)).items.filter((i) => i.kind === 'board').map((i) => i.id),
    [b.id]
  );
  await restore(second.undoToken);
  await edit({ action: 'delete', ids: [b.id], page: other });
  await control(other, 'leave');
  assert.equal((await get(project + '/stats')).bytes, 0);
  assert.equal(await doc(draft.doc), undefined);
  assert.ok(hashes.every((hash) => !existsSync(path.join(data, 'blobs', hash))));
  assert.equal(db.prepare('pragma foreign_key_check').all().length, 0);
});

test('超时后拒绝撤销，重启回收已到期的草稿，同时保留已交付和旧客户端数据', async (t) => {
  const { server, data, get, post, project, pack, moved, upload, confirm, doc, edit, restore } =
    await setupCanvas(t);
  const page = { id: randomBytes(32).toString('hex'), generation: 1 };
  await post(project + '/canvas-undo', { action: 'open', page });
  const create = async (group) => upload(pack(['A'], 'A', moved, 'full'), { groupId: group });
  const group = async (name) => (await post(project + '/groups', { name }, 201)).id;
  const history = await create(await group('交付')),
    draft = await create(await group('回收')),
    old = await create(await group('旧客户端'));
  const del = async (release, params) =>
    edit({ action: 'delete', ids: [(await doc(release.doc)).boards[0].id], ...params });
  const stored = await del(history, { page });
  await confirm(history.id);
  const expiring = await del(draft, { page });
  const legacy = await del(old, {});
  const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
  db.prepare('UPDATE canvas_undo_pages SET expires=0').run();
  db.close();
  await restore(expiring.undoToken, 409);
  await server.stop();
  await server.start();
  assert.equal(await doc(draft.doc), undefined);
  assert.ok((await get(`/releases/${history.id}`)).items.length > 0);
  await restore(stored.undoToken, 409);
  await restore(legacy.undoToken);
  assert.ok((await get(project + '/stats')).bytes > 0);
});

test('项目版本统计随确认交付、画板删除、撤销和版本删除更新', async (t) => {
  const { api, get, project, pack, moved, both, upload, confirm, doc, edit, restore } =
    await setupCanvas(t);
  async function expectCounts(branches, releases) {
    for (const role of ['root', 'viewer']) {
      const stats = await get(project + '/stats', role);
      assert.deepEqual([stats.branches, stats.releases], [branches, releases]);
    }
  }
  const first = await upload(pack(['A'], 'A', moved, 'full'));
  await expectCounts(1, 0);
  await confirm(first.id);
  const next = await upload(both, { doc: first.doc, base: first.id });
  await expectCounts(2, 1);

  const [a, b] = (await doc(first.doc)).boards;
  const removed = await edit({ ids: [a.id], action: 'delete' });
  await expectCounts(1, 0);
  await confirm(next.id);
  await expectCounts(1, 1);
  await edit({ ids: [b.id], action: 'delete' });
  await expectCounts(0, 0);
  await restore(removed.undoToken);
  await expectCounts(2, 2);

  const { token } = await get(`/releases/${next.id}/removal`);
  await api('root', 'DELETE', `/releases/${next.id}`, { token });
  await expectCounts(1, 1);
});

test('美术转为研发或访客后可预览本人草稿，不能改动原文件夹内的画板和版本', async (t) => {
  const { api, project, get, both, group, upload, doc } = await setupCanvas(t);
  const { user } = await get('/session', 'designer');
  const folder = await group('我的设计', 'designer');
  const draft = await upload(both, { groupId: folder }, project, 'designer');
  const url = `/releases/${draft.id}`;
  for (const role of ['developer', 'viewer']) {
    await api('root', 'PATCH', `${project}/members/${user.id}`, { role });
    const design = await doc(draft.doc, 'designer');
    assert.equal(design.groupId, folder);
    assert.equal(design.releases[0].id, draft.id);
    assert.equal(design.canArrange, false);
    assert.equal(design.canEdit, false);
    await api(
      'designer',
      'PUT',
      `${url}/boards/${design.boards[0].id}/position`,
      { x: 8, y: 4 },
      403
    );
    await api('designer', 'PATCH', url, { displayName: '新名字' }, 403);
    await api('designer', 'DELETE', url, {}, 403);
    await api('designer', 'POST', `${url}/confirm`, {}, 403);
  }
});

test('项目画布的画板操作与交付历史', async (t) => {
  const {
    data,
    server,
    api,
    get,
    post,
    pid,
    project,
    other,
    pack,
    moved,
    both,
    upload,
    confirm,
    group,
    docs,
    doc,
    edit,
    board,
    change
  } = await setupCanvas(t);
  const originalGroup = await group('原组');
  const designerGroup = await group('美术分组', 'designer');
  const foreignGroup = await group('外项目组', 'root', other);
  const first = await upload(both, { groupId: originalGroup });
  const loose = await upload(both);
  const foreign = await upload(both, {}, other);
  await confirm(first.id);
  await confirm(loose.id);
  const [a, b] = (await doc(first.doc)).boards;
  const [c, d] = (await doc(loose.doc)).boards;
  const foreignId = (await docs('root', other))[0].boards[0].id;
  await post(`/releases/${first.id}/comments`, { board: a.id, x: 1, y: 1, body: '确认位置' }, 201);
  const history = await get(`/releases/${first.id}`);
  const slice = history.items.find((i) => i.kind === 'slice');
  const archiveRoute = `/releases/${first.id}/slices.zip`;
  const archiveFiles = unzipSync(await get(archiveRoute));

  await t.test('多板单选、文档分组继承、权限与实时刷新', async () => {
    assert.equal(a.key, '10');
    assert.deepEqual(
      [a.canEdit, a.canDelete, a.groupIds, c.groupIds],
      [true, true, [originalGroup], [null]]
    );
    assert.equal((await board(first.doc, a.id)).hasComments, 1);
    assert.equal((await board(first.doc, b.id)).hasComments, 0);
    assert.equal((await doc(first.doc)).hasHiddenBoards, false);
    for (const user of ['designer', 'viewer']) {
      const [entry] = (await doc(first.doc, user)).boards;
      assert.deepEqual([entry.canEdit, entry.canDelete], [false, false]);
      await edit({ ids: [a.id], action: 'rename', name: '未授权' }, 403, user);
    }
    const prior = await change();
    const wake = get(`/changes?project=${pid}&since=${prior.cursor}`);
    await edit({ ids: [a.id], action: 'rename', name: '  新画板名  ' });
    assert.ok((await wake).content > prior.content);
    assert.deepEqual(
      (await doc(first.doc)).boards.map((i) => i.name),
      ['新画板名', b.name]
    );
    await api('root', 'PATCH', `${project}/documents/${first.doc}/group`, {
      groupId: designerGroup
    });
    const [entry] = (await doc(first.doc, 'designer')).boards;
    assert.deepEqual(
      [entry.groupIds, entry.canEdit, entry.canDelete],
      [[designerGroup], true, false]
    );
    await edit({ ids: [a.id], action: 'rename', name: '美术校对' }, 200, 'designer');
    await edit({ ids: [a.id], action: 'delete' }, 403, 'designer');
    await edit({ ids: [a.id], action: 'add', groupId: originalGroup }, 403, 'designer');
    await edit({ ids: [a.id, c.id], action: 'rename', name: '越权' }, 403, 'designer');
    assert.equal((await board(first.doc, a.id)).name, '美术校对');
  });

  await t.test('跨文件批量添加、新建分组、并发合并、清空旧分组', async () => {
    const add = (groupId) => edit({ ids: [a.id, c.id], action: 'add', groupId });
    const rev = (await change()).content;
    const { groupId: extra, updated } = await edit({
      ids: [a.id, c.id],
      action: 'add',
      newGroupName: '追踪'
    });
    assert.equal(updated, 2);
    assert.ok((await change()).content > rev);
    const another = await group('复核');
    await Promise.all([add(originalGroup), add(another)]);
    await add(another);
    assert.deepEqual(
      new Set((await board(first.doc, a.id)).groupIds),
      new Set([designerGroup, originalGroup, extra, another])
    );
    assert.deepEqual(
      new Set((await board(loose.doc, c.id)).groupIds),
      new Set([null, originalGroup, extra, another])
    );
    await edit({ ids: [c.id], action: 'move', groupId: another });
    assert.deepEqual((await board(loose.doc, c.id)).groupIds, [another]);
    await api('root', 'DELETE', `${project}/groups/${another}`);
    assert.deepEqual((await board(loose.doc, c.id)).groupIds, [null]);
    await edit({ ids: [c.id], action: 'add', groupId: extra });
    assert.deepEqual((await board(loose.doc, c.id)).groupIds, [null, extra]);
    await edit({ ids: [a.id, c.id], action: 'move', groupId: null });
    assert.deepEqual((await board(first.doc, a.id)).groupIds, [null]);
    assert.deepEqual((await board(first.doc, b.id)).groupIds, [designerGroup]);
    await edit({ ids: [a.id], action: 'add', groupId: originalGroup });
    assert.deepEqual((await board(first.doc, a.id)).groupIds, [null, originalGroup]);
  });

  await t.test('拒绝无效目标、跨项目资产与已过期选择；失败批次零写入', async () => {
    const expected = {
      [a.id]: (await board(first.doc, a.id)).stateToken,
      [c.id]: (await board(loose.doc, c.id)).stateToken
    };
    await edit({ ids: [a.id], action: 'rename', name: '协作更新', expected });
    const rev = (await change()).content;
    await edit({ ids: [c.id, a.id], action: 'move', newGroupName: '应回滚', expected }, 409);
    for (const invalid of [
      { ids: [], action: 'delete' },
      { ids: ['1'], action: 'delete' },
      { ids: [a.id], action: 'rename', name: ' ' },
      { ids: [a.id], action: 'copy' },
      { ids: [a.id], action: 'move' },
      { ids: [a.id], action: 'move', groupId: false },
      { ids: [a.id], action: 'add', groupId: null, newGroupName: '二选一' }
    ])
      await edit(invalid, 400);
    await edit({ ids: [a.id], action: 'move', groupId: foreignGroup }, 404);
    await edit({ ids: [a.id], action: 'move', newGroupName: '原组' }, 409);
    await edit({ ids: [a.id, foreignId], action: 'add', newGroupName: '应回滚' }, 404);
    await edit({ ids: [a.id, slice.id], action: 'delete' }, 404);
    assert.equal((await change()).content, rev);
    assert.ok(!(await get(project + '/groups')).some((g) => g.name === '应回滚'));
  });

  await t.test('软删除、后续交付与重启保留画布状态；旧包和评论可追溯', async () => {
    await edit({ ids: [a.id], action: 'delete' });
    assert.deepEqual(
      (await doc(first.doc)).boards.map((i) => i.id),
      [b.id]
    );
    assert.equal((await doc(first.doc)).hasHiddenBoards, true);
    await edit({ ids: [a.id, b.id], action: 'rename', name: '过期' }, 404);
    assert.equal((await board(first.doc, b.id)).name, b.name);
    await edit({ ids: [b.id], action: 'rename', name: '跨版本保留' });
    const next = await upload(pack(['A', 'B'], 'B', moved, 'full'), {
      doc: first.doc,
      base: first.id
    });
    assert.notEqual(next.id, first.id);
    let current = await doc(first.doc);
    assert.equal(current.releases[0].id, next.id);
    assert.deepEqual(
      current.boards.map((i) => [i.id, i.name]),
      [[b.id, '跨版本保留']]
    );
    assert.equal((await doc(first.doc, 'viewer')).releases[0].id, next.id);
    await confirm(next.id);
    const one = await upload(pack(['A'], 'A', moved, 'full'), { doc: first.doc, base: next.id });
    assert.notEqual(one.id, next.id);
    await edit({ ids: [b.id], action: 'delete' }, 404);
    await server.stop();
    await server.start();
    current = await doc(first.doc);
    assert.equal(current.hasHiddenBoards, true);
    assert.deepEqual(current.boards, []);
    assert.deepEqual((await doc(first.doc, 'viewer')).boards, []);
    assert.deepEqual(await get(`/releases/${first.id}`), history);
    assert.deepEqual(unzipSync(await get(archiveRoute)), archiveFiles);
    assert.equal((await get(`/releases/${first.id}/comments`))[0].body, '确认位置');
    assert.deepEqual(
      (await get(`/releases/${next.id}`)).items
        .filter((i) => i.kind === 'board')
        .map((i) => i.name),
      ['A', 'B']
    );
    assert.ok(
      !(await get(project + '/documents')).some((i) => 'boards' in i || 'hasHiddenBoards' in i)
    );
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      const noBoards = Number(
        db.prepare('INSERT INTO documents(pid,name) VALUES(?,?)').run(pid, '旧空文件')
          .lastInsertRowid
      );
      assert.deepEqual((await doc(noBoards)).boards, []);
      assert.equal((await doc(noBoards)).hasHiddenBoards, false);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      db.close();
    }
  });

  await t.test('同文档同 key 更换资产编号继承管理状态，同 key 的其他文件独立', async () => {
    const oldRelease = await get(`/releases/${loose.id}`);
    await edit({ ids: [c.id], action: 'rename', name: '换号前名称' });
    await edit({ ids: [c.id], action: 'move', groupId: originalGroup });
    await edit({ ids: [c.id], action: 'add', groupId: designerGroup });
    await edit({ ids: [d.id], action: 'delete' });
    // Keep the published snapshot and its assets/versions intact. Simulate a legacy
    // allocator key change so the ordinary import allocates new IDs for these layer keys.
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      db.prepare("UPDATE assets SET key='legacy:'||key WHERE doc=? AND kind='board'").run(
        loose.doc
      );
    } finally {
      db.close();
    }
    const next = await upload(pack(['A', 'B'], 'B', moved, 'full'), {
      doc: loose.doc,
      base: loose.id
    });
    const current = await doc(loose.doc);
    assert.equal(current.hasHiddenBoards, true);
    assert.equal(current.boards.length, 1);
    const [reassigned] = current.boards;
    assert.notEqual(reassigned.id, c.id);
    assert.equal(reassigned.key, c.key);
    assert.equal(reassigned.name, '换号前名称');
    assert.deepEqual(new Set(reassigned.groupIds), new Set([originalGroup, designerGroup]));
    const swapped = (await get(`/releases/${next.id}`)).items.filter((i) => i.kind === 'board');
    assert.deepEqual(
      swapped.map((i) => i.key),
      [c.key, d.key]
    );
    assert.notEqual(swapped[1].id, d.id);
    await edit({ ids: [c.id], action: 'delete' }, 404);
    const {
      boards: [copy]
    } = await post(project + '/canvas-board-copies', { ids: [reassigned.id], groupId: null }, 201);
    await edit({ ids: [reassigned.id], action: 'rename', name: '换号后名称' });
    await confirm(next.id);
    assert.equal((await doc(loose.doc, 'viewer')).boards[0].name, '换号后名称');
    assert.deepEqual(await get(`/releases/${loose.id}`), oldRelease);
    assert.deepEqual(
      swapped.map((i) => i.name),
      ['A', 'B']
    );
    await edit({ ids: [reassigned.id], action: 'delete' });
    const copiedDoc = await doc(copy.doc);
    assert.equal(copiedDoc.hasHiddenBoards, false);
    assert.deepEqual(
      copiedDoc.boards.map((i) => [i.key, i.name, i.groupIds]),
      [[c.key, '换号前名称 副本', [null]]]
    );
  });

  await t.test('物理文件删除后陈旧画板 ID 无法命中新文件', async () => {
    const newest = await upload(pack(['A', 'B'], 'B', moved, 'full'), { groupId: originalGroup });
    const retired = (await doc(newest.doc)).boards.map((i) => i.id);
    const scope = await get(`/documents/${newest.doc}/removal`);
    await api('root', 'DELETE', `/documents/${newest.doc}`, { token: scope.token });
    const removal = await get(`/documents/${loose.doc}/removal`);
    await api('root', 'DELETE', `/documents/${loose.doc}`, { token: removal.token });
    const replacement = await upload(both);
    const fresh = (await doc(replacement.doc)).boards;
    assert.ok(fresh.every((i) => ![c.id, d.id, ...retired].includes(i.id)));
    await edit({ ids: retired, action: 'delete' }, 404);
    await edit({ ids: [c.id], action: 'delete' }, 404);
    assert.deepEqual(
      fresh.map((i) => i.groupIds),
      [[null], [null]]
    );
  });
});

test('画板删除的整批撤销与旧库升级', async (t) => {
  await t.test('跨文件整批撤销保留位置与分组，重启后凭据只能消费一次', async (t) => {
    const {
      data,
      server,
      cookies,
      api,
      project,
      other,
      both,
      upload,
      confirm,
      group,
      docs,
      doc,
      edit,
      restore,
      board,
      change
    } = await setupCanvas(t);
    const first = await upload(both, { groupId: await group('原组') });
    const loose = await upload(both);
    await confirm(first.id);
    await confirm(loose.id);
    const [a] = (await doc(first.doc)).boards;
    const [c] = (await doc(loose.doc)).boards;
    await edit({ action: 'add', ids: [a.id], groupId: await group('美术分组') });
    await api('root', 'PUT', `${project}/board-positions`, {
      positions: [
        { release: first.id, id: a.id, x: -35, y: 74 },
        { release: loose.id, id: c.id, x: 510, y: 406 }
      ]
    });
    const selected = () => Promise.all([board(first.doc, a.id), board(loose.doc, c.id)]);
    const before = await selected();
    const ids = [a.id, c.id];
    const expected = Object.fromEntries(before.map((entry) => [entry.id, entry.stateToken]));
    const command = { ids, action: 'delete', expected };
    const { updated, undoToken, ...otherFields } = await edit(command);
    assert.deepEqual(otherFields, {});
    assert.equal(updated, 2);
    assert.match(undoToken, /^[0-9a-f]{64}$/);
    assert.deepEqual(await selected(), [undefined, undefined]);
    await edit(command, 404);
    await server.stop();
    await server.start();
    for (const token of [null, [], {}, '']) await restore(token, 400);
    const expired = await restore('0'.repeat(64), 409);
    assert.deepEqual(
      await api('root', 'PUT', other + '/canvas-boards', { action: 'restore', undoToken }, 409),
      expired
    );
    assert.deepEqual(await restore(undoToken, 409, 'designer'), expired);
    await restore(undoToken, 403, 'viewer');
    await restore(undoToken, 401, 'anonymous');
    assert.deepEqual(await selected(), [undefined, undefined]);
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      const hashes = db
        .prepare('SELECT DISTINCT batchHash FROM canvas_board_deletions WHERE board IN (?,?)')
        .all(...ids);
      assert.equal(hashes.length, 1);
      assert.notEqual(hashes[0].batchHash, undoToken);
      assert.deepEqual(await restore(hashes[0].batchHash, 409), expired);
      for (const user of ['root', 'viewer']) {
        const projection = JSON.stringify(await docs(user));
        assert.ok(!projection.includes(undoToken) && !projection.includes(hashes[0].batchHash));
      }
    } finally {
      db.close();
    }
    const prior = await change();
    const concurrent = await Promise.all(
      [1, 2].map(() =>
        fetch(server.url + '/api' + project + '/canvas-boards', {
          method: 'PUT',
          headers: { cookie: cookies.get('root'), 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'restore', undoToken })
        })
      )
    );
    assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409]);
    assert.deepEqual(await concurrent.find((r) => r.ok).json(), { updated: 2 });
    assert.ok((await change()).content > prior.content);
    for (const [index, { stateToken, ...fields }] of (await selected()).entries()) {
      const { stateToken: oldToken, ...oldFields } = before[index];
      assert.deepEqual(fields, oldFields);
      assert.notEqual(stateToken, oldToken);
    }
    await edit(command, 409);
    const fresh = await edit({ ids, action: 'delete' });
    assert.notEqual(fresh.undoToken, undoToken);
    assert.deepEqual(await restore(undoToken, 409), expired);
    assert.deepEqual(await selected(), [undefined, undefined]);
    assert.deepEqual(await restore(fresh.undoToken), { updated: 2 });
  });

  await t.test('撤销仅限原操作者，并重新检查项目及每个设计文件的删除权限', async (t) => {
    const { api, get, project, both, upload, group, doc, edit, restore, board } =
      await setupCanvas(t);
    const first = await upload(both);
    const [a] = (await doc(first.doc)).boards;
    const designerGroup = await group('美术分组', 'designer');
    const { user } = await get('/session', 'designer');
    const own = await upload(both, { groupId: designerGroup }, project, 'designer');
    const [ownBoard] = (await doc(own.doc, 'designer')).boards;
    const lead = (uids) => api('root', 'PATCH', project + '/lead', { uids });
    await lead([user.id]);
    const { undoToken } = await edit(
      { action: 'delete', ids: [a.id, ownBoard.id] },
      200,
      'designer'
    );
    await restore(undoToken, 409); // Even the workspace administrator cannot claim another user's grant.
    await lead([]);
    await restore(undoToken, 403, 'designer');
    await api('root', 'PATCH', `${project}/members/${user.id}`, { role: 'viewer' });
    await restore(undoToken, 403, 'designer');
    assert.equal(await board(first.doc, a.id), undefined);
    assert.equal(await board(own.doc, ownBoard.id), undefined);
    await api('root', 'PATCH', `${project}/members/${user.id}`, { role: 'designer' });
    await lead([user.id]);
    assert.deepEqual(await restore(undoToken, 200, 'designer'), { updated: 2 });
    await lead([]);
  });

  await t.test('批内一张画板退出当前版本或文件被移除时，其他画板保持隐藏', async (t) => {
    const { api, get, pack, moved, both, upload, group, doc, confirm, edit, restore, board } =
      await setupCanvas(t);
    const temp = await upload(both, { groupId: await group('撤销过期') });
    const [keep, removed] = (await doc(temp.doc)).boards;
    const sibling = await upload(both, { groupId: await group('撤销保留') });
    assert.notEqual(sibling.doc, temp.doc);
    const [otherBoard] = (await doc(sibling.doc)).boards;
    const { undoToken } = await edit({
      ids: [keep.id, removed.id, otherBoard.id],
      action: 'delete'
    });
    await confirm(temp.id);
    const next = await upload(pack(['A'], 'A', moved, 'full'), { doc: temp.doc, base: temp.id });
    assert.equal((await doc(temp.doc)).releases[0].id, next.id);
    await restore(undoToken, 409);
    assert.deepEqual((await doc(temp.doc)).boards, []);
    assert.equal(await board(sibling.doc, otherBoard.id), undefined);
    const removal = await get(`/documents/${temp.doc}/removal`);
    await api('root', 'DELETE', `/documents/${temp.doc}`, { token: removal.token });
    await restore(undoToken, 409);
    assert.equal(await board(sibling.doc, otherBoard.id), undefined);
  });

  await t.test('从仅有 hidden 标记的旧库升级，保留旧删除，新批次可以跨版本撤销', async (t) => {
    const { data, server, pack, moved, both, upload, group, doc, edit, restore, confirm } =
      await setupCanvas(t);
    const legacyGroup = await group('升级前分组');
    const legacy = await upload(both, { groupId: legacyGroup });
    const [old, visible] = (await doc(legacy.doc)).boards;
    const prior = await edit({ ids: [old.id], action: 'delete' });
    await server.stop();
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      // Reproduce the previous schema with existing hidden metadata and no undo records.
      db.exec('DROP TABLE canvas_board_deletions');
    } finally {
      db.close();
    }
    await server.start();
    const after = await doc(legacy.doc);
    assert.equal(after.hasHiddenBoards, true);
    assert.deepEqual(after.boards, [visible]);
    await restore(prior.undoToken, 409);
    const fresh = await edit({ ids: [visible.id], action: 'delete' });
    await confirm(legacy.id);
    const next = await upload(pack(['A', 'B'], 'B', moved, 'full'), {
      doc: legacy.doc,
      base: legacy.id
    });
    assert.notEqual(next.id, legacy.id);
    assert.deepEqual(await restore(fresh.undoToken), { updated: 1 });
    const restored = await doc(legacy.doc);
    assert.equal(restored.hasHiddenBoards, true);
    assert.deepEqual(
      restored.boards.map((item) => [item.id, item.groupIds]),
      [[visible.id, [legacyGroup]]]
    );
  });
});
