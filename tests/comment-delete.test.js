import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { boardMoveFixture } from './scope-fixture.js';
import { service } from './service.js';

test('交付标注评论删除权限', async (t) => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-comment-delete-'));
  const server = service(data);
  t.after(async () => {
    await server.stop();
    await fs.rm(data, { recursive: true, force: true });
  });
  await server.start();
  const cookies = new Map();
  async function request(user, method, route, body, status = 200) {
    const headers = cookies.has(user) ? { Cookie: cookies.get(user) } : {};
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await fetch(server.url + '/api' + route, { method, headers, body });
    const json = await response.json();
    assert.equal(response.status, status, `${method} ${route} ${JSON.stringify(json)}`);
    if (response.headers.has('set-cookie'))
      cookies.set(user, response.headers.get('set-cookie').split(';')[0]);
    return json;
  }

  const password = 'Local-comment-test12';
  await request('admin', 'POST', '/setup', { name: '工作台管理员', password });
  const { id: pid } = await request('admin', 'POST', '/projects', { name: '评论验收' }, 201);
  for (const [user, role] of [
    ['author', 'designer'],
    ['peer', 'developer']
  ]) {
    const { token } = await request('admin', 'POST', `/projects/${pid}/invites`, { role }, 201);
    await request(user, 'POST', `/invites/${token}/accept`, { name: user, password });
  }
  for (const [user, name] of [
    ['admin', '工作台管理员'],
    ['author', 'author'],
    ['peer', 'peer']
  ]) {
    await request(user, 'POST', '/logout');
    await request(user, 'POST', '/login', { name, password });
  }
  const author = (await request('author', 'GET', '/session')).user;
  const peer = (await request('peer', 'GET', '/session')).user;
  const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
  try {
    // Reproduce the original comments table before posting through the HTTP API.
    db.exec(`DROP TABLE comments;
      CREATE TABLE comments(id INTEGER PRIMARY KEY,release INTEGER REFERENCES releases,board INTEGER REFERENCES assets,uid INTEGER REFERENCES users,body TEXT,x REAL,y REAL,w REAL,h REAL,created TEXT NOT NULL)`);
    // Project owner cannot be assigned by the role editor. Seed that role independently of users.admin.
    db.prepare("UPDATE members SET role='owner' WHERE pid=? AND uid=?").run(pid, peer.id);
  } finally {
    db.close();
  }
  assert.equal(peer.admin, 0);
  assert.equal((await request('peer', 'GET', '/projects'))[0].role, 'owner');

  const { pack, original, updated } = await boardMoveFixture();
  const form = new FormData();
  form.set('archive', new Blob([pack(['A'], 'A', original)]), '合成交付.zip');
  form.set('note', '首版');
  const first = await request('admin', 'POST', `/projects/${pid}/import`, form);
  const release = (id) => request('admin', 'GET', `/releases/${id}`);
  const board = (await release(first.id)).items.find((i) => i.kind === 'board').id;
  const confirm = (id) => request('admin', 'POST', `/releases/${id}/confirm`, {});
  const comments = (id) => `/releases/${id}/comments`;
  const list = (user, id, status) => request(user, 'GET', comments(id), undefined, status);
  const post = async (user, id, body) =>
    (await request(user, 'POST', comments(id), { board, x: 1, y: 1, body }, 201)).id;
  const remove = (user, id, cid, status = 200, body) =>
    request(user, 'DELETE', `${comments(id)}/${cid}`, body, status);
  await confirm(first.id);
  const old = await post('author', first.id, '旧版作者标注');
  const keep = await post('peer', first.id, '同版本其他标注');
  const existing = await list('author', first.id);
  form.set('doc', first.doc);
  form.set('base', first.id);
  form.set('note', '第二版');
  form.set('archive', new Blob([pack(['A'], 'A', updated, 'full')]), '交付.zip');
  form.set('intent', 'review');
  const endpoint = `/projects/${pid}/import`;
  const { review } = await request('admin', 'POST', endpoint, form);
  form.delete('intent');
  form.set('scope', 'full');
  form.set('reviewToken', review.choices.full.token);
  const { id: current } = await request('admin', 'POST', endpoint, form);
  const ok = { ok: true };
  const missing = { error: '当前交付中没有此评论' };

  await t.test('原表升级保留旧评论、作者和标注位置', async () => {
    await server.stop();
    await server.start();
    assert.deepEqual(await list('author', first.id), existing);
    assert.deepEqual(
      existing.map((c) => [c.id, c.uid, c.author, c.canDelete]),
      [
        [old, author.id, author.name, true],
        [keep, peer.id, peer.name, false]
      ]
    );
  });
  const recent = await post('author', current, '新版作者标注');
  const retained = await post('author', current, '移除成员后保留');
  const protectedRows = await list('admin', current);

  await t.test('非管理员项目 owner 仅可删除本人评论，匿名请求须登录', async () => {
    const peerRows = await list('peer', first.id);
    assert.deepEqual(
      peerRows.map((c) => c.canDelete),
      [false, true]
    );
    assert.deepEqual(
      await remove('peer', first.id, old, 403, { uid: author.id, admin: 1, canDelete: true }),
      {
        error: '当前账号没有删除此评论的权限'
      }
    );
    const login = { error: '请先登录' };
    assert.deepEqual(await list('anon', first.id, 401), login);
    assert.deepEqual(await remove('anon', first.id, old, 401), login);
    assert.deepEqual(await list('peer', first.id), peerRows);
  });

  await t.test('降为访客仍可删除已发布历史版本的本人评论，草稿权限优先', async () => {
    await request('admin', 'PATCH', `/projects/${pid}/members/${author.id}`, { role: 'viewer' });
    assert.deepEqual(await list('author', first.id), existing);
    const draft = { error: '此交付仍为草稿' };
    assert.deepEqual(await list('author', current, 403), draft);
    assert.deepEqual(await remove('author', current, recent, 403), draft);
    assert.deepEqual(await remove('author', first.id, old), ok);
    assert.deepEqual(await remove('author', first.id, old, 404), missing);
    assert.deepEqual(await list('author', first.id), [existing[1]]);
    assert.deepEqual(await list('admin', current), protectedRows);
  });

  await confirm(current);
  const releasesBefore = await Promise.all([release(first.id), release(current)]);
  await t.test('校验 URL 版本归属，访客可删除本人新版评论', async () => {
    assert.deepEqual(await remove('admin', current, keep, 404), missing);
    assert.deepEqual(await remove('author', first.id, recent, 404), missing);
    assert.deepEqual(await remove('admin', 999999, recent, 404), { error: '交付版本不存在' });
    assert.deepEqual(await list('author', current), protectedRows);
    assert.deepEqual(await remove('author', current, recent), ok);
    assert.deepEqual(
      await list('author', current),
      protectedRows.filter((c) => c.id === retained)
    );
    assert.deepEqual(await list('peer', first.id), [{ ...existing[1], canDelete: true }]);
  });

  await t.test('移出项目后不能列举或删除，工作台管理员可删除其他作者评论', async () => {
    await request('admin', 'DELETE', `/projects/${pid}/members/${author.id}`);
    const forbidden = { error: '当前角色没有此操作权限' };
    assert.deepEqual(await list('author', current, 403), forbidden);
    assert.deepEqual(await remove('author', current, retained, 403), forbidden);
    assert.deepEqual(await remove('author', current, old, 403), forbidden);
    assert.deepEqual(
      await list('admin', current),
      protectedRows.filter((c) => c.id === retained)
    );
    assert.deepEqual(await remove('admin', current, retained), ok);
    assert.deepEqual(await list('admin', current), []);
  });

  await t.test('重启后新增评论不会复用已删 ID，重试保留新评论及各版资料', async () => {
    await server.stop();
    await server.start();
    const fresh = await post('peer', current, '删除之后新建');
    assert.ok(fresh > retained);
    assert.deepEqual(await remove('admin', current, retained, 404), missing);
    assert.deepEqual(
      (await list('admin', current)).map((c) => [c.id, c.canDelete]),
      [[fresh, true]]
    );
    assert.deepEqual(await list('admin', first.id), [{ ...existing[1], canDelete: true }]);
    assert.deepEqual(await Promise.all([release(first.id), release(current)]), releasesBefore);
  });
});
