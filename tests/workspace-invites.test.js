import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { digest } from '../server/infra/storage.js';
import { service } from './service.js';
import { boardMoveFixture } from './scope-fixture.js';

test('工作台邀请注册与跨项目成员管理', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-invites-'));
  const server = service(dir);
  t.after(async () => {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await server.start();
  const password = randomUUID();
  const cookies = new Map();
  async function call(user, route, data, method) {
    const headers = {};
    if (cookies.has(user)) headers.cookie = cookies.get(user);
    let body = data;
    if (data !== undefined && !(data instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(data);
    }
    const r = await fetch(server.url + '/api' + route, {
      method: method ?? (data === undefined ? 'GET' : 'POST'),
      headers,
      body
    });
    if (r.headers.has('set-cookie')) cookies.set(user, r.headers.get('set-cookie').split(';')[0]);
    return { status: r.status, json: await r.json() };
  }
  async function request(status, user, route, data, method) {
    const result = await call(user, route, data, method);
    assert.equal(result.status, status, result.json.error);
    return result.json;
  }
  const sqlite = (fn) => {
    const db = new DatabaseSync(path.join(dir, 'studio.sqlite'));
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const { id: root } = await request(200, 'root', '/setup', { name: '旧库管理员', password });
  const { id: a } = await request(201, 'root', '/projects', { name: '项目 A' });
  const { id: b } = await request(201, 'root', '/projects', { name: '项目 B' });
  const projectA = `/projects/${a}`,
    projectB = `/projects/${b}`;
  const old = await request(201, 'root', projectA + '/invites', { role: 'developer' });
  const manager = await request(201, 'root', projectA + '/invites', { role: 'designer' });
  await request(200, 'manager', `/invites/${manager.token}/accept`, { name: '项目管理', password });
  const { user: owner } = await request(200, 'manager', '/session');
  await server.stop();
  sqlite((db) => {
    db.exec(`ALTER TABLE users ADD COLUMN loginName TEXT;
      CREATE UNIQUE INDEX user_login ON users(coalesce(loginName,name));
      UPDATE users SET loginName='迁移前账号' WHERE name='项目管理'`);
    db.exec(`ALTER TABLE project_leads RENAME TO leads_multi;
      CREATE TABLE project_leads(pid INTEGER PRIMARY KEY, uid INTEGER NOT NULL,
        FOREIGN KEY(pid,uid) REFERENCES members(pid,uid) ON DELETE CASCADE);
      INSERT INTO project_leads SELECT pid,uid FROM leads_multi;
      DROP TABLE leads_multi`);
    db.exec('DROP TABLE workspace_invites'); // Original schema, including an outstanding project invite.
    db.prepare("UPDATE members SET role='owner' WHERE pid=? AND uid=?").run(a, owner.id);
  });
  await server.start();
  await t.test('旧库补表，旧账号、项目角色和待用邀请继续工作', async () => {
    assert.deepEqual(
      (await request(200, 'manager', '/projects')).map((p) => [p.id, p.role]),
      [[a, 'owner']]
    );
    await request(200, 'manager', '/logout', {});
    await request(401, 'anon', '/login', { name: '迁移前账号', password });
    await request(200, 'manager', '/login', { name: '项目管理', password });
    assert.deepEqual(await request(200, 'old', `/invites/${old.token}`), {
      name: '项目 A',
      role: 'developer'
    });
    await request(200, 'old', `/invites/${old.token}/accept`, { name: '旧邀请成员', password });
    assert.equal((await request(200, 'old', '/projects'))[0].role, 'developer');
  });
  const invites = '/workspace-invites';
  await t.test('仅全局管理员可设定新密码，成功后旧密码和目标账号旧会话失效', async () => {
    const route = `/settings/members/${owner.id}/password`;
    const next = { password: '123' };
    await request(401, 'anon', route, next, 'PUT');
    await request(403, 'manager', route, next, 'PUT');
    await request(400, 'root', route, { password: '' }, 'PUT');
    await request(200, 'manager', '/projects');
    await request(200, 'root', route, next, 'PUT');
    await request(401, 'manager', '/projects');
    await request(401, 'manager', '/login', { name: '项目管理', password });
    await request(200, 'manager', '/login', { name: '项目管理', ...next });
    await request(200, 'root', '/projects');
  });
  const generate = async () => (await request(201, 'root', invites, {})).token;
  const accept = (token) => `${invites}/${token}/accept`;
  await t.test('改名同时更新网页与插件登录，旧名可注册独立账号', async () => {
    const invite = await generate();
    const { id } = await request(201, 'artist', accept(invite), {
      name: 'artist',
      password: '123'
    });
    await request(200, 'artist', '/login', { name: 'artist', password: '123' });
    await request(201, 'root', projectA + '/members', { uid: id, role: 'designer' });
    const group = await request(201, 'artist', projectA + '/groups', { name: '署名测试' });
    const r = await request(201, 'artist', '/me/name-request', { name: '美术同事' });
    assert.equal((await request(200, 'artist', '/session')).user.name, 'artist');
    const inbox = '/settings/inbox';
    await request(403, 'artist', inbox);
    await request(403, 'artist', inbox + '/' + r.id, { status: 'approved' });
    assert.equal((await request(200, 'root', inbox))[0].requested, '美术同事');
    await request(200, 'root', inbox + '/' + r.id, { status: 'approved' });
    await request(409, 'root', inbox + '/' + r.id, { status: 'approved' });
    assert.equal((await request(200, 'artist', '/session')).user.name, '美术同事');
    await request(401, 'anon', '/login', { name: 'artist', password: '123' });
    await request(401, 'anon', '/photoshop/login', { name: 'artist', password: '123' });
    await request(200, 'anon', '/photoshop/login', { name: '美术同事', password: '123' });
    const replacement = await request(201, 'reused-name', accept(await generate()), {
      name: 'artist',
      password: '456'
    });
    assert.notEqual(replacement.id, id);
    assert.deepEqual(await request(200, 'reused-name', '/projects'), []);
    await request(401, 'anon', '/login', { name: 'artist', password: '123' });
    await request(200, 'reused-name', '/login', { name: 'artist', password: '456' });
    const groups = await request(200, 'root', projectA + '/groups');
    const owned = groups.find((g) => g.id === group.id);
    assert.deepEqual([owned.creatorId, owned.creatorName], [id, '美术同事']);
    await request(409, 'root', '/me/name-request', { name: 'artist' });
    await request(200, 'root', '/me/name-request', { name: '工作台负责人' });
    assert.deepEqual(await request(200, 'root', inbox), []);
    await request(401, 'anon', '/login', { name: '旧库管理员', password });
    await request(200, 'root', '/login', { name: '工作台负责人', password });
    assert.equal((await request(200, 'root', '/session')).user.name, '工作台负责人');
    await request(200, 'root', '/me/name-request', { name: '旧库管理员' });
    for (const password of ['1', 'a'.repeat(200)]) {
      await request(200, 'root', `/settings/members/${id}/password`, { password }, 'PUT');
      await request(200, 'artist', '/login', { name: '美术同事', password });
    }
  });
  const token = await generate();
  await t.test('仅工作台管理员可签发，邀请按散列存储、七天到期，两类邀请独立', async () => {
    await request(401, 'anon', invites, {});
    for (const user of ['manager', 'old']) await request(403, user, invites, {});
    const row = sqlite((db) => db.prepare('SELECT * FROM workspace_invites').get());
    assert.equal(row.token, digest(token));
    const { expires } = await request(200, 'anon', `${invites}/${token}`);
    assert.equal(row.expires, expires);
    assert.ok(Math.abs(expires - Date.now() - 7 * 86400000) < 60000);
    await request(404, 'anon', `/invites/${token}`);
    await request(404, 'anon', `${invites}/${old.token}`);
    const expired = await generate();
    sqlite((db) =>
      db.prepare('UPDATE workspace_invites SET expires=0 WHERE token=?').run(digest(expired))
    );
    await request(404, 'anon', `${invites}/${expired}`);
    await request(404, 'anon', accept(expired), { name: '已过期', password });
  });
  await t.test('失败可重试，同时领取仅创建一个普通账号', async () => {
    await request(409, 'manager', accept(token), { name: '登录中', password });
    await request(409, 'anon', accept(token), { name: '旧库管理员', password });
    await request(400, 'anon', accept(token), { name: '', password });
    await request(400, 'anon', accept(token), { name: '新成员', password: '' });
    const attempts = await Promise.all(
      ['新成员甲', '新成员乙'].map((name) => call(name, accept(token), { name, password }))
    );
    assert.deepEqual(attempts.map((r) => r.status).sort(), [201, 404]);
    assert.equal(
      sqlite((db) => db.prepare("SELECT count(*) n FROM users WHERE name LIKE '新成员%'").get().n),
      1
    );
    await request(404, 'anon', `${invites}/${token}`);
    await request(404, 'anon', accept(token), { name: '重复注册', password });
  });
  const account = sqlite((db) =>
    db.prepare("SELECT id,name FROM users WHERE name LIKE '新成员%'").get()
  );
  const uid = account.id;
  await request(200, 'new', '/login', { name: account.name, password });
  const { pack, original } = await boardMoveFixture();
  const form = new FormData();
  form.set('archive', new Blob([pack(['A'], 'A', original)]), 'test.zip');
  form.set('note', '已发布资料');
  const release = await request(200, 'root', projectA + '/import', form);
  await request(200, 'root', `/releases/${release.id}/confirm`, {});
  const releasePath = `/releases/${release.id}`;
  const board = (await request(200, 'root', releasePath)).items.find((i) => i.kind === 'board');
  const search = '/member-candidates?name=' + encodeURIComponent('新成员');
  await t.test('无项目可登录，资料与管理接口按项目授权', async () => {
    assert.equal((await request(200, 'new', '/session')).user.admin, 0);
    assert.deepEqual(await request(200, 'new', '/projects'), []);
    for (const route of [
      projectA + '/documents',
      releasePath,
      releasePath + `/assets/${board.id}/preview`
    ])
      await request(403, 'new', route);
    for (const [user, project, status] of [
      ['new', projectA, 403],
      ['old', projectA, 403],
      ['manager', projectB, 403],
      ['anon', projectA, 401]
    ]) {
      await request(status, user, project + search);
      await request(status, user, project + '/members');
      await request(status, user, project + '/members', { uid, role: 'viewer' });
    }
    await request(400, 'manager', projectA + '/member-candidates');
    assert.deepEqual(await request(200, 'manager', projectA + search), [
      { id: uid, name: account.name }
    ]);
    assert.deepEqual(
      await request(
        200,
        'manager',
        projectA + '/member-candidates?name=' + encodeURIComponent('旧库')
      ),
      []
    );
    await request(404, 'manager', projectA + '/members', { uid: root, role: 'viewer' });
    await request(400, 'manager', projectA + '/members', { uid, role: 'owner' });
  });
  await t.test('跨项目独立分配，重复添加返回 409，修改和移除只影响当前项目', async () => {
    await request(201, 'manager', projectA + '/members', { uid, role: 'designer' });
    await request(201, 'root', projectB + '/members', { uid, role: 'viewer' });
    const roles = async () => (await request(200, 'new', '/projects')).map((p) => [p.id, p.role]);
    assert.deepEqual(await request(200, 'manager', projectA + search), []);
    assert.match(
      (await request(409, 'manager', projectA + '/members', { uid, role: 'developer' })).error,
      /已在本项目/
    );
    assert.deepEqual(await roles(), [
      [a, 'designer'],
      [b, 'viewer']
    ]);
    await request(200, 'new', releasePath);
    await request(200, 'manager', projectA + `/members/${uid}`, { role: 'developer' }, 'PATCH');
    assert.deepEqual(await roles(), [
      [a, 'developer'],
      [b, 'viewer']
    ]);
    await request(200, 'manager', projectA + `/members/${uid}`, undefined, 'DELETE');
    assert.deepEqual(await roles(), [[b, 'viewer']]);
    await request(403, 'new', releasePath);
  });
  await t.test('工作台移除统一撤销项目、负责人和会话，保留历史署名', async () => {
    const route = `/settings/members/${uid}`;
    await request(201, 'manager', projectA + '/members', { uid, role: 'designer' });
    const { user: artist } = await request(200, 'old', '/session');
    await request(
      200,
      'manager',
      projectA + `/members/${artist.id}`,
      { role: 'designer' },
      'PATCH'
    );
    const group = await request(201, 'old', projectA + '/groups', { name: '同事的分组' });
    const upload = new FormData();
    upload.set('format', 'image');
    upload.set('source', new Blob([original]), '成员原稿.png');
    upload.set('note', '作者首次提交');
    const own = await request(200, 'new', projectA + '/import', upload);
    await request(200, 'new', `/releases/${own.id}/confirm`, {});
    const docPath = `/documents/${own.doc}`;
    await request(200, 'manager', projectA + docPath + '/group', { groupId: group.id }, 'PATCH');
    async function checkAttribution(removed) {
      const documents = await request(200, 'old', projectA + '/documents');
      const doc = documents.find((d) => d.id === own.doc);
      assert.equal(doc.creatorRemoved, removed);
      assert.equal(doc.releases[0].authorRemoved, removed);
      assert.equal(doc.creatorId, uid);
      assert.equal(doc.creatorName, account.name);
      assert.equal(doc.releases[0].authorName, account.name);
      assert.equal(doc.canDelete, false);
      await request(403, 'old', docPath + '/removal');
      await request(403, 'old', docPath, {}, 'DELETE');
    }
    await request(200, 'root', projectA + '/lead', { uids: [uid, owner.id] }, 'PATCH');
    await request(200, 'root', projectA + `/members/${uid}`, undefined, 'DELETE');
    assert.deepEqual(
      (await request(200, 'root', projectA)).leads.map((p) => p.id),
      [owner.id]
    );
    await checkAttribution(0);
    await request(201, 'manager', projectA + '/members', { uid, role: 'designer' });
    await request(200, 'root', projectA + '/lead', { uid }, 'PATCH');
    await request(200, 'root', projectB + '/lead', { uids: [uid, root] }, 'PATCH');
    const { id } = await request(201, 'new', releasePath + '/comments', {
      board: board.id,
      body: '移除前的标注',
      x: 0,
      y: 0
    });
    await request(200, 'second', '/login', { name: account.name, password });
    await request(401, 'anon', route, undefined, 'DELETE');
    await request(403, 'manager', route, undefined, 'DELETE');
    await request(403, 'root', `/settings/members/${root}`, undefined, 'DELETE');
    await request(200, 'root', route, undefined, 'DELETE');
    await request(404, 'root', route, undefined, 'DELETE');
    for (const user of ['new', 'second']) await request(401, user, '/projects');
    await request(401, 'new', '/login', { name: account.name, password });
    const workspaceRegistration = accept(await generate());
    const projectInvite = await request(201, 'root', projectA + '/invites', { role: 'viewer' });
    const projectRegistration = `/invites/${projectInvite.token}/accept`;
    for (const registration of [workspaceRegistration, projectRegistration]) {
      const result = await request(409, 'anon', registration, { name: account.name, password });
      assert.match(result.error, /账号名已停用/);
    }
    const replacement = await request(201, 'replacement', workspaceRegistration, {
      name: '接任同事',
      password
    });
    assert.notEqual(replacement.id, uid);
    assert.deepEqual(await request(200, 'replacement', '/projects'), []);
    await request(200, 'guest', projectRegistration, { name: '新访客', password });
    assert.deepEqual(
      (await request(200, 'guest', '/projects')).map((p) => [p.id, p.role]),
      [[a, 'viewer']]
    );
    for (const project of [projectA, projectB]) {
      const detail = await request(200, 'root', project);
      assert.ok(!detail.members.some((m) => m.id === uid));
      assert.notEqual(detail.lead?.id, uid);
      assert.deepEqual(await request(200, 'root', project + search), []);
      await request(404, 'root', project + '/members', { uid, role: 'viewer' });
    }
    await checkAttribution(1);
    for (const project of [projectA, projectB])
      assert.deepEqual(
        (await request(200, 'root', project)).leads.map((p) => p.id),
        [root]
      );
    await request(200, 'root', docPath + '/removal');
    await request(200, 'root', projectA + '/lead', { uids: [artist.id] }, 'PATCH');
    const review = await request(200, 'old', docPath + '/removal');
    await request(200, 'old', docPath, { token: review.token }, 'DELETE');
    const { members } = await request(200, 'root', '/settings/members');
    assert.ok(!members.some((m) => m.id === uid));
    const comments = await request(200, 'root', releasePath + '/comments');
    assert.equal(comments.find((c) => c.id === id).authorRemoved, 1);
    assert.equal(comments.find((c) => c.id === id).author, account.name);
  });
});
