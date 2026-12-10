import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { boardMoveFixture } from './scope-fixture.js';
import { service } from './service.js';

test('项目画布的画板操作与交付历史', async (t) => {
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
  const upload = async (bytes, fields = {}, route = project) => {
    const form = new FormData();
    form.set('archive', new Blob([bytes]), '两板.zip');
    form.set('note', '交付');
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return post(route + '/import', form);
  };
  const confirm = (id) => post(`/releases/${id}/confirm`, {});
  const group = async (name, user = 'root', route = project) =>
    (await post(route + '/groups', { name }, 201, user)).id;
  const originalGroup = await group('原组');
  const designerGroup = await group('美术分组', 'designer');
  const foreignGroup = await group('外项目组', 'root', other);
  const first = await upload(both, { groupId: originalGroup });
  const loose = await upload(both);
  const foreign = await upload(both, {}, other);
  await confirm(first.id);
  await confirm(loose.id);
  const docs = (user = 'root', route = project) => get(route + '/documents?canvas=1', user);
  const doc = async (id, user) => (await docs(user)).find((d) => d.id === id);
  const [a, b] = (await doc(first.doc)).boards;
  const [c, d] = (await doc(loose.doc)).boards;
  const foreignId = (await docs('root', other))[0].boards[0].id;
  const edit = (body, status, user = 'root') =>
    api(user, 'PUT', project + '/canvas-boards', body, status);
  const board = async (docId, id) => (await doc(docId)).boards.find((item) => item.id === id);
  const change = () => get(`/changes?project=${pid}`);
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
    assert.equal((await doc(first.doc, 'viewer')).releases[0].id, first.id);
    await confirm(next.id);
    const one = await upload(pack(['A'], 'A', moved, 'full'), { doc: first.doc, base: next.id });
    assert.notEqual(one.id, next.id);
    await edit({ ids: [b.id], action: 'delete' }, 404);
    await server.stop();
    await server.start();
    current = await doc(first.doc);
    assert.equal(current.hasHiddenBoards, true);
    assert.deepEqual(current.boards, []);
    assert.deepEqual(
      (await doc(first.doc, 'viewer')).boards.map((i) => i.name),
      ['跨版本保留']
    );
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
