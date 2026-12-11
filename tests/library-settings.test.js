import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { boardMoveFixture } from './scope-fixture.js';
import { migrateNestedGroups } from '../server/infra/migrations/library.js';
import { service } from './service.js';

test('迁移旧分组保留文件位置、创建人和曾使用过的分组编号', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE projects(id INTEGER PRIMARY KEY); CREATE TABLE users(id INTEGER PRIMARY KEY);
      CREATE TABLE document_groups(id INTEGER PRIMARY KEY AUTOINCREMENT,pid INTEGER REFERENCES projects,name TEXT COLLATE NOCASE,creatorId INTEGER REFERENCES users,UNIQUE(pid,name));
      CREATE TABLE documents(id INTEGER PRIMARY KEY,groupId INTEGER REFERENCES document_groups ON DELETE SET NULL);
      INSERT INTO users VALUES(2); INSERT INTO projects VALUES(1); INSERT INTO document_groups VALUES(4,1,'old',2),(8,1,'unused',2);
      DELETE FROM document_groups WHERE id=8; INSERT INTO documents VALUES(6,4); BEGIN`);
    migrateNestedGroups(db);
    migrateNestedGroups(db);
    db.exec('COMMIT');
    assert.equal(db.prepare('SELECT groupId FROM documents WHERE id=6').get().groupId, 4);
    assert.equal(db.prepare('SELECT creatorId FROM document_groups WHERE id=4').get().creatorId, 2);
    assert.equal(
      db
        .prepare("INSERT INTO document_groups(pid,name,creatorId,parentId) VALUES(1,'old',2,4)")
        .run().lastInsertRowid,
      9
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('项目库、设置与旧库迁移', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-library-'));
  const data = path.join(dir, 'data');
  const baseline = process.env.GAMEUI_BASELINE_DIR;
  let server = service(data, baseline);
  t.after(async () => {
    await server.stop();
    if (process.env.GAMEUI_LIBRARY_EVIDENCE)
      await fs.cp(data, path.join(process.env.GAMEUI_LIBRARY_EVIDENCE, 'upgraded-data'), {
        recursive: true
      });
    await fs.rm(dir, { recursive: true, force: true });
  });
  await server.start();
  t.diagnostic(`旧库服务 ${server.url}`);
  const cookies = new Map();
  const password = randomUUID();
  async function api(user, method, route, body, status = 200) {
    const headers = {};
    if (cookies.has(user)) headers.cookie = cookies.get(user);
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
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
  const get = (user, route, status) => api(user, 'GET', route, undefined, status);
  const post = (user, route, body, status) => api(user, 'POST', route, body, status);
  const patch = (user, route, body, status) => api(user, 'PATCH', route, body, status);
  const del = (user, route, status) => api(user, 'DELETE', route, undefined, status);
  const root = (await post('root', '/setup', { name: 'root', password })).id;
  const project = async (name) => (await post('root', '/projects', { name }, 201)).id;
  const a = await project('A'),
    b = await project('B'),
    c = await project('C');
  const A = `/projects/${a}`,
    B = `/projects/${b}`,
    C = `/projects/${c}`;
  const directory = '/settings/members';
  async function account(name) {
    const { token } = await post('root', '/workspace-invites', {}, 201);
    return (await post(name, `/workspace-invites/${token}/accept`, { name, password }, 201)).id;
  }
  const designer = await account('designer'),
    viewer = await account('viewer'),
    empty = await account('empty');
  await post('root', A + '/members', { uid: designer, role: 'designer' }, 201);
  await post('root', A + '/members', { uid: viewer, role: 'viewer' }, 201);
  await post('root', B + '/members', { uid: viewer, role: 'designer' }, 201);
  const pending = await post('root', B + '/invites', { role: 'developer' }, 201);
  const workspacePending = await post('root', '/workspace-invites', {}, 201);
  const { original, moved, updated } = await boardMoveFixture();
  async function upload(route, name, bytes, previous) {
    const form = new FormData();
    form.set('format', 'image');
    form.set('source', new Blob([bytes]), name);
    form.set('note', '测试交付');
    if (previous) {
      form.set('doc', previous.doc);
      form.set('base', previous.id);
    }
    return post('root', route + '/import', form);
  }
  const confirm = (r) => post('root', `/releases/${r.id}/confirm`, {});
  const z = await upload(A, 'Zulu.png', original);
  await confirm(z);
  const z2 = await upload(A, 'Zulu.png', moved, z);
  await confirm(z2);
  const alpha = await upload(A, 'alpha.png', updated);
  await confirm(alpha);
  const alphaTwin = await upload(A, 'alpha.png', original);
  await confirm(alphaTwin);
  const secret = await upload(A, 'Hidden.png', updated);
  await upload(A, 'Zulu.png', updated, z2);
  const other = await upload(B, 'Other.png', moved);
  await confirm(other);
  const source = (await get('root', `/releases/${z.id}`)).items.find((i) => i.kind === 'source');
  const resource = `/releases/${z.id}/assets/${source.id}`;
  const before = await get('root', resource + '/file');
  const oldHistory = await get('root', resource + '/history');
  assert.deepEqual(before, original);
  await server.stop();
  const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys=ON');
    // CI can exercise the original schema without an additional checkout. A pinned baseline
    // service creates this schema directly when GAMEUI_BASELINE_DIR is supplied.
    if (!baseline)
      db.exec(`DROP TABLE project_leads; DROP INDEX documents_group;
      DROP TABLE document_creator_counters; ALTER TABLE documents DROP COLUMN creatorNumber;
      ALTER TABLE documents DROP COLUMN creatorId; ALTER TABLE documents DROP COLUMN groupId; DROP TABLE document_groups`);
    assert.equal(
      db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='project_leads'").get().n,
      0
    );
    db.prepare("UPDATE members SET role='owner' WHERE pid=? AND uid=?").run(b, viewer);
    db.prepare('DELETE FROM members WHERE pid=?').run(c);
    // Exact timestamps make tie-breaking and visibility of new drafts reproducible.
    db.prepare('UPDATE releases SET confirmed=? WHERE id IN (?,?)').run(
      '2020-01-01T00:00:00.000Z',
      alpha.id,
      alphaTwin.id
    );
    db.prepare('UPDATE releases SET created=? WHERE id IN (?,?)').run(
      '2019-01-01T00:00:00.000Z',
      alpha.id,
      alphaTwin.id
    );
    db.prepare('UPDATE releases SET created=? WHERE confirmed IS NULL').run(
      '2090-01-01T00:00:00.000Z'
    );
  } finally {
    db.close();
  }
  if (process.env.GAMEUI_LIBRARY_EVIDENCE) {
    await fs.cp(data, path.join(process.env.GAMEUI_LIBRARY_EVIDENCE, 'old-data'), {
      recursive: true
    });
  }
  server = service(data);
  await server.start();
  t.diagnostic(`迁移服务 ${server.url}`);
  for (const user of ['root', 'designer', 'viewer', 'empty']) {
    await post(user, '/logout', {});
    await post(user, '/login', { name: user, password });
  }
  await t.test('目录、零项目、旧邀请、项目身份与负责人', async () => {
    assert.deepEqual(
      (await get('root', A + '/documents')).map((doc) => doc.creatorNumber).sort(),
      [1, 2, 3, 4]
    );
    assert.equal((await get('root', B + '/documents'))[0].creatorNumber, 1);
    await get('anon', directory, 401);
    for (const user of ['designer', 'viewer', 'empty']) await get(user, directory, 403);
    const { members } = await get('root', directory);
    assert.deepEqual(
      members.find((m) => m.id === empty),
      { id: empty, name: 'empty', admin: 0, projects: [] }
    );
    assert.deepEqual(members.find((m) => m.id === viewer).projects, [
      { id: a, name: 'A', role: 'viewer' },
      { id: b, name: 'B', role: 'owner' }
    ]);
    assert.deepEqual(
      members.find((m) => m.id === root).projects.map((p) => p.id),
      [a, b]
    );
    assert.deepEqual(await get('empty', '/projects'), []);
    const projects = await get('root', '/projects');
    assert.deepEqual(
      projects.map((p) => p.lead),
      [{ id: root, name: 'root' }, null, null]
    );
    assert.deepEqual(await get('root', A), projects[0]);
    const before = await get('viewer', A);
    await patch('viewer', B + '/lead', { uid: viewer }, 403);
    await patch('root', A + '/lead', { uid: empty }, 400);
    await patch('root', A + '/lead', {}, 400);
    const lead = { id: viewer, name: 'viewer' };
    assert.deepEqual(await patch('root', A + '/lead', { uid: viewer }), { lead });
    assert.deepEqual(await get('viewer', A), {
      ...before,
      lead,
      leads: [lead],
      permissions: projects[0].permissions
    });
    await patch('root', A + '/members/' + viewer, { role: 'developer' });
    assert.deepEqual((await get('viewer', A)).lead, lead);
    await patch('root', A + '/members/' + viewer, { role: 'viewer' });
    await patch('root', A + '/lead', { uids: [designer, viewer] });
    await patch('viewer', A, { previous: 'A', name: '  新名称  ' });
    assert.equal((await get('root', A)).name, '新名称');
    await patch('root', A, { previous: 'A', name: '过时修改' }, 409);
    await patch('root', A, { previous: '新名称', name: '   ' }, 400);
    await patch('root', A, { previous: '新名称', name: 'A' });
    await patch('designer', B, { previous: 'B', name: '跨项目修改' }, 403);
    await get('designer', A + '/members');
    await get('viewer', A + '/members');
    await patch('root', A + '/lead', { uids: [viewer], previous: [root] }, 409);
    await patch('root', A + '/lead', { uids: [root] });
    await patch('designer', A, { previous: 'A', name: '普通成员修改' }, 403);
    await get('designer', A + '/members', 403);
    await get('empty', A, 403);
    await get('designer', B, 403);
    assert.deepEqual(await get('pending', `/invites/${pending.token}`), {
      name: 'B',
      role: 'developer'
    });
    await post('pending', `/invites/${pending.token}/accept`, { name: 'pending', password });
    await post(
      'joined',
      `/workspace-invites/${workspacePending.token}/accept`,
      { name: 'joined', password },
      201
    );
    assert.deepEqual(await get('joined', '/projects'), []);
    assert.deepEqual(
      (await get('pending', '/projects')).map((p) => [p.id, p.role]),
      [[b, 'developer']]
    );
    const created = await project('新建');
    assert.deepEqual((await get('root', `/projects/${created}`)).lead, { id: root, name: 'root' });
  });
  await t.test('旧文档、可见更新时间、名称及稳定排序、搜索', async () => {
    const stats = await get('designer', A + '/stats');
    assert.deepEqual([stats.psds, stats.branches, stats.releases], [0, 6, 4]);
    const published = await get('viewer', A + '/stats');
    assert.deepEqual([published.psds, published.branches, published.releases], [0, 4, 4]);
    assert.ok(published.bytes > 0 && stats.bytes >= published.bytes);
    await get('empty', A + '/stats', 403);
    const docs = await get('designer', A + '/documents');
    assert.deepEqual(
      docs.map((d) => d.id),
      [secret.doc, alphaTwin.doc, alpha.doc, z.doc]
    );
    assert.ok(docs.every((d) => d.groupId === null && d.creatorId === root && !d.canDelete));
    const filtered = await get('viewer', A + '/documents?q=ALP&sort=name');
    assert.deepEqual(
      filtered.map((d) => d.id),
      [alpha.doc, alphaTwin.doc]
    );
    assert.deepEqual(
      (await get('viewer', A + '/documents?sort=name')).map((d) => d.id),
      [alpha.doc, alphaTwin.doc, z.doc]
    );
    const byTime = await get('viewer', A + '/documents?sort=updated');
    assert.deepEqual(
      byTime.map((d) => d.id),
      [z.doc, alphaTwin.doc, alpha.doc]
    );
    assert.equal(byTime[0].updatedAt, byTime[0].releases[0].confirmed);
    assert.equal(docs.find((d) => d.id === z.doc).updatedAt, '2090-01-01T00:00:00.000Z');
    assert.deepEqual(await get('viewer', A + '/documents?q=Hidden'), []);
    assert.deepEqual(await get('viewer', A + '/documents?q=%25'), []);
    await get('viewer', A + '/documents?sort=other', 400);
  });
  const groups = A + '/groups',
    foreignGroups = B + '/groups';
  const move = (route, doc) => `${route}/documents/${doc}/group`;
  const g = await post('designer', groups, { name: '大厅' }, 201);
  const h = await post('root', groups, { name: '战斗' }, 201);
  const foreign = await post('root', foreignGroups, { name: '大厅' }, 201);
  await t.test('共享分组、移动、名称校验与跨项目约束', async () => {
    assert.deepEqual(g, { id: g.id, pid: a, name: '大厅', creatorId: designer, parentId: null });
    await post('designer', groups, { name: ' 大厅 ' }, 409);
    await post('designer', groups, { name: '    ' }, 400);
    await patch('designer', `${groups}/${h.id}`, { name: '大厅' }, 403);
    assert.deepEqual(await patch('designer', `${groups}/${g.id}`, { name: '主大厅' }), {
      ...g,
      name: '主大厅'
    });
    assert.equal((await get('viewer', groups)).length, 2);
    await get('designer', foreignGroups, 403);
    await post('viewer', groups, { name: '阻止' }, 403);
    await post('pending', foreignGroups, { name: '阻止' }, 403);
    await patch('viewer', move(A, z.doc), { groupId: g.id }, 403);
    await del('viewer', `${groups}/${g.id}`, 403);
    await del('designer', `${groups}/${h.id}`, 403);
    await patch('root', `${groups}/${foreign.id}`, { name: '错配' }, 404);
    await del('root', `${groups}/${foreign.id}`, 404);
    await patch('root', move(A, other.doc), { groupId: g.id }, 404);
    await patch('root', move(A, z.doc), { groupId: foreign.id }, 404);
    await patch('root', move(A, z.doc), {}, 400);
    for (const groupId of [g.id, h.id, null, g.id]) {
      assert.deepEqual(await patch('root', move(A, z.doc), { groupId }), { ok: true });
      assert.equal((await get('viewer', A + '/documents?q=zulu'))[0].groupId, groupId);
    }
    await patch('root', A + '/lead', { uids: [viewer] });
    await del('root', A + '/members/' + viewer);
    assert.equal((await get('root', A)).lead.id, root);
    assert.deepEqual((await get('root', directory)).members.find((m) => m.id === viewer).projects, [
      { id: b, name: 'B', role: 'owner' }
    ]);
    for (const route of [A, groups, A + '/documents?q=Zulu', resource + '/file'])
      await get('viewer', route, 403);
    await patch('viewer', move(A, z.doc), { groupId: null }, 403);
    await post('root', A + '/members', { uid: viewer, role: 'viewer' }, 201);
    assert.equal((await get('viewer', A)).lead.id, root);
    await patch('root', B + '/lead', { uid: viewer });
    assert.deepEqual(await patch('root', B + '/lead', { uid: null }), {
      lead: { id: root, name: 'root' }
    });
    await patch('root', A + '/lead', { uid: root });
    await patch('root', A + '/lead', { uid: null });
  });
  await t.test('仅顶层创建人能创建子分组，同级重名被拒绝，父目录可搜索后代文件', async () => {
    const child = await post('designer', groups, { parentId: g.id, name: '子目录' }, 201);
    const leaf = await post('designer', groups, { parentId: child.id, name: '详情' }, 201);
    await post('designer', groups, { parentId: g.id, name: '子目录' }, 409);
    const other = await post('root', groups, { parentId: h.id, name: '子目录' }, 201);
    await post('root', groups, { parentId: child.id, name: '违规' }, 403);
    await patch('root', A + '/lead', { uids: [viewer] });
    await post('viewer', groups, { parentId: g.id, name: '违规' }, 403);
    await patch('root', A + '/lead', { uids: [root] });
    await post('root', groups, { parentId: foreign.id, name: '跨项目' }, 404);
    const sub = (await get('designer', groups)).find((row) => row.id === leaf.id);
    assert.equal(sub.path, '主大厅 / 子目录 / 详情');
    assert.equal(sub.canCreateChild, true);
    await patch('root', move(A, z.doc), { groupId: leaf.id });
    assert.ok(
      (await get('viewer', A + '/documents?q=' + encodeURIComponent('主大厅'))).some(
        (row) => row.id === z.doc
      )
    );
    await del('designer', `${groups}/${child.id}`, 409);
    await del('designer', `${groups}/${leaf.id}`);
    assert.equal(
      (await get('root', A + '/documents')).find((row) => row.id === z.doc).groupId,
      null
    );
    await patch('root', move(A, z.doc), { groupId: g.id });
    await del('designer', `${groups}/${child.id}`);
    await del('root', `${groups}/${other.id}`);
  });
  await t.test('两位美术独立拥有文件和分组，目录移动和后续交付不转移删除权', async () => {
    const otherArtist = await account('otherArtist');
    await post('root', A + '/members', { uid: otherArtist, role: 'designer' }, 201);
    const form = new FormData();
    form.set('format', 'image');
    form.set('source', new Blob([original]), '分组归属.png');
    form.set('note', '建档');
    form.set('groupName', '导入时建组');
    const first = await post('designer', A + '/import', form);
    const route = `/documents/${first.doc}`;
    const group = (await get('designer', groups)).find((g) => g.name === '导入时建组');
    assert.equal(group.creatorId, designer);
    assert.ok(group.canDelete);
    assert.equal(
      (await get('otherArtist', groups)).find((g) => g.id === group.id).canDelete,
      false
    );
    await del('otherArtist', `${groups}/${group.id}`, 403);
    const snapshot = await get('otherArtist', `/releases/${first.id}`);
    const board = snapshot.items.find((i) => i.kind === 'board');
    await post('otherArtist', `/releases/${first.id}/confirm`, {}, 403);
    await post(
      'otherArtist',
      `/releases/${first.id}/comments`,
      { board: board.id, x: 0, y: 0, body: '这里可以评论' },
      201
    );
    await patch('root', A + '/lead', { uids: [root, otherArtist] });
    const editDraft = {
      doc: first.doc,
      base: first.id,
      revision: snapshot.revision,
      editDraft: '1',
      note: '负责人审阅后修改'
    };
    const draftForm = new FormData();
    for (const [field, value] of Object.entries(editDraft)) draftForm.set(field, value);
    await post('otherArtist', A + '/import', draftForm);
    assert.equal((await get('designer', `/releases/${first.id}`)).note, editDraft.note);
    await patch('root', A + '/lead', { uids: [root] });
    await post('root', `/releases/${first.id}/confirm`, { revision: snapshot.revision + 1 });
    const source = snapshot.items.find((i) => i.kind === 'source');
    assert.deepEqual(
      await get('otherArtist', `/releases/${first.id}/assets/${source.id}/file`),
      original
    );
    await post(
      'otherArtist',
      `/documents/${first.doc}/assets/${board.id}`,
      { base: first.id, name: '禁止改名', note: '改名' },
      404
    );
    await post('otherArtist', `/releases/${first.id}/boards/${board.id}/packs`, {}, 404);
    form.delete('groupName');
    form.set('groupId', group.id);
    form.set('source', new Blob([updated]), '新文件.png');
    await post('otherArtist', A + '/import', form, 403);
    form.delete('groupId');
    form.set('doc', first.doc);
    form.set('base', first.id);
    form.set('revision', snapshot.revision + 1);
    form.set('source', new Blob([updated]), '分组归属.png');
    await post('otherArtist', A + '/import', form, 403);
    await post('designer', A + '/import', form);
    await patch('otherArtist', move(A, first.doc), { groupId: null }, 403);
    await patch('designer', move(A, first.doc), { groupId: h.id }, 403);
    await patch('root', move(A, first.doc), { groupId: h.id });
    await get('designer', route + '/removal', 403);
    await patch('root', move(A, first.doc), { groupId: null });
    const review = await get('designer', route + '/removal');
    assert.equal(review.versions, 2);
    await get('otherArtist', route + '/removal', 403);
    await api('otherArtist', 'DELETE', route, { token: review.token }, 403);
    await patch('root', A + '/members/' + designer, { role: 'developer' });
    await api('designer', 'DELETE', route, { token: review.token }, 403);
    await patch('root', A + '/members/' + designer, { role: 'designer' });
    await api('designer', 'DELETE', route, { token: review.token });
    await del('root', `${groups}/${group.id}`);
    // This account is the project administrator in B and a viewer in A.
    const otherRoute = `/documents/${other.doc}`;
    const otherReview = await get('viewer', otherRoute + '/removal');
    await api('viewer', 'DELETE', otherRoute, { token: otherReview.token });
    await get('viewer', `/documents/${z.doc}/removal`, 403);
  });
  await server.stop();
  await server.start();
  t.diagnostic(`重启服务 ${server.url}`);
  await t.test('重启保留选择和共享分组，删组保全历史与下载', async () => {
    for (const route of [A, B]) assert.equal((await get('root', route)).lead.id, root);
    assert.equal((await get('root', C)).lead, null);
    const restartGroups = await get('designer', groups);
    assert.ok(restartGroups.some((row) => row.id === g.id && row.name === '主大厅'));
    assert.equal((await get('viewer', A + '/documents?q=zulu'))[0].groupId, g.id);
    assert.deepEqual(await del('designer', `${groups}/${g.id}`), { ok: true });
    assert.equal((await get('viewer', A + '/documents?q=zulu'))[0].groupId, null);
    assert.deepEqual(await get('designer', resource + '/history'), oldHistory);
    assert.deepEqual(await get('designer', resource + '/file'), before);
    assert.deepEqual(await get('designer', `/releases/${z2.id}/assets/${source.id}/file`), moved);
    assert.deepEqual(await get('root', foreignGroups), [
      {
        ...foreign,
        path: foreign.name,
        creatorName: 'root',
        creatorRemoved: 0,
        canCreateChild: true,
        canDelete: true
      }
    ]);
    await get('viewer', resource + '/file', 403);
    await del('designer', `${groups}/${g.id}`, 404);
  });
});
