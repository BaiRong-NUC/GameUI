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
    db.exec(`DROP TABLE comment_reads; DROP TABLE comment_replies; DROP TABLE comments;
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
  const inbox = (user) => request(user, 'GET', '/me/design-updates');
  await t.test('评论通知限当前交付和项目成员，选人、全员和重试按收件人去重', async () => {
    const id = await post('author', current, '请检查切图尺寸');
    const path = `${comments(current)}/${id}`;
    const notify = (recipients, status = 200) =>
      request('author', 'POST', path + '/notify', { recipients }, status);
    const history = (user) => request(user, 'GET', path + '/notify');
    assert.deepEqual(await history('author'), []);
    await notify([peer.id, -1], 400);
    await notify([author.id], 400);
    await notify([], 400);
    await request(
      'author',
      'POST',
      `${comments(first.id)}/${id}/notify`,
      { recipients: 'all' },
      404
    );
    assert.deepEqual(await inbox('peer'), []);
    assert.deepEqual(await notify([peer.id, peer.id]), { sent: 1 });
    const recipient = { id: peer.id, name: peer.name };
    assert.deepEqual(await history('author'), [{ ...recipient, sentByMe: 1 }]);
    assert.deepEqual(await history('admin'), [{ ...recipient, sentByMe: 0 }]);
    assert.deepEqual(await request('author', 'GET', `${comments(current)}/${recent}/notify`), []);
    await request('author', 'GET', `${comments(first.id)}/${id}/notify`, undefined, 404);
    const [item] = await inbox('peer');
    assert.equal(item.commentNotification, true);
    assert.equal(item.commentId, id);
    await request('peer', 'DELETE', '/me/design-updates/' + encodeURIComponent(item.job));
    assert.deepEqual(await history('peer'), [{ ...recipient, sentByMe: 0 }]);
    assert.deepEqual(await notify('all'), { sent: 1 });
    assert.deepEqual(await notify('all'), { sent: 0 });
    assert.deepEqual(await inbox('peer'), []);
    assert.deepEqual(await inbox('author'), []);
    await request('author', 'PATCH', path, { body: '请检查尺寸和颜色' });
    assert.equal((await inbox('admin'))[0].note, '请检查尺寸和颜色');
    await remove('author', current, id);
    assert.deepEqual(await inbox('admin'), []);
  });
  await t.test('个人删除未读通知后，评论、其他收件人和后续回复均可正常查看', async () => {
    const body = '请 @author 和 @peer 查看';
    const id = await post('admin', first.id, body);
    const threadPath = `${comments(first.id)}/${id}`;
    const [notification] = await inbox('author');
    await request('peer', 'PUT', '/me/design-updates/read', { jobs: [notification.job] });
    await server.stop();
    const legacy = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      legacy.exec('ALTER TABLE design_recipients DROP COLUMN dismissed');
    } finally {
      legacy.close();
    }
    await server.start();
    assert.equal((await inbox('peer'))[0].isRead, true);
    const dismiss = '/me/design-updates/' + encodeURIComponent(notification.job);
    const counts = () => request('author', 'GET', '/me/inbox-counts');
    assert.equal((await counts()).comments, 1);
    await request('peer', 'DELETE', dismiss, { uid: author.id });
    assert.equal((await counts()).comments, 1);
    assert.equal((await inbox('author')).length, 1);
    await request('author', 'DELETE', dismiss);
    await request('author', 'DELETE', dismiss);
    assert.equal((await counts()).comments, 0);
    assert.equal((await list('peer', first.id)).find((item) => item.id === id).body, body);
    for (const text of ['暂时移除提及', body + '最新调整'])
      await request('admin', 'PATCH', threadPath, { body: text });
    assert.deepEqual(await inbox('author'), []);
    assert.deepEqual(await inbox('peer'), []);
    await request('admin', 'POST', `${threadPath}/replies`, { body: '@author 新回复' }, 201);
    assert.deepEqual(
      (await inbox('author')).map((item) => item.note),
      ['@author 新回复']
    );
    await remove('admin', first.id, id);
  });
  await t.test('@评论与回复复用画板收件箱，按完整姓名去重并随评论删除', async () => {
    const body = '请 @author 核对。@author @peer';
    const id = await post('peer', first.id, body);
    const [notification] = await inbox('author');
    assert.deepEqual(
      [notification.release, notification.board, notification.note],
      [first.id, board, body]
    );
    assert.equal((await inbox('author')).length, 1);
    assert.deepEqual(await inbox('peer'), []);
    assert.deepEqual(await inbox('admin'), []);
    const reply = '邮箱 work@peer.com；@peerExtra，@peer 已核对';
    const replies = `${comments(first.id)}/${id}/replies`;
    const firstReply = await request('author', 'POST', replies, { body: reply }, 201);
    assert.deepEqual(
      (await inbox('peer')).map((n) => n.note),
      [reply]
    );
    await request(
      'author',
      'POST',
      `${comments(first.id)}/${id}/replies`,
      { body: 'work@peer.com @peerExtra' },
      201
    );
    assert.equal((await inbox('peer')).length, 2);
    const nested = await request(
      'admin',
      'POST',
      replies,
      { parentReply: firstReply.id, body: '收到修改' },
      201
    );
    const delivered = (await inbox('author')).filter((n) => n.replyId === nested.id);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].commentId, id);
    assert.equal((await inbox('peer')).length, 2);
    await request(
      'author',
      'POST',
      `${comments(first.id)}/${keep}/replies`,
      { parentReply: firstReply.id, body: '跨讨论' },
      400
    );
    await request(
      'author',
      'POST',
      replies,
      { parentReply: firstReply.id, body: '再补充一句' },
      201
    );
    assert.equal((await inbox('author')).length, 2);
    await remove('peer', first.id, id);
    assert.deepEqual(await inbox('peer'), []);
    assert.deepEqual(await inbox('author'), []);
  });
  await t.test('回复和阅读状态按成员与交付隔离，刷新、重启和删除后保持一致', async () => {
    const id = await post('author', first.id, '旧交付的讨论');
    const threadPath = `${comments(first.id)}/${id}`;
    const load = async (user) =>
      (await request(user, 'GET', comments(first.id) + '?threads=1')).find((c) => c.id === id);
    assert.equal((await load('author')).isRead, false);
    for (const other of ['admin', 'peer'])
      await request(other, 'PATCH', threadPath, { body: '代改', uid: author.id }, 403);
    await request('author', 'PATCH', threadPath, { body: '   ' }, 400);
    await request('author', 'PATCH', threadPath, {
      body: '更正后的内容',
      previous: '旧交付的讨论'
    });
    await request(
      'author',
      'PATCH',
      threadPath,
      { body: '过期的改动', previous: '旧交付的讨论' },
      409
    );
    assert.equal((await load('peer')).body, '更正后的内容');
    assert.equal((await load('peer')).isRead, false);
    await request('peer', 'PUT', threadPath + '/read', { read: true, uid: author.id });
    assert.equal((await load('peer')).isRead, true);
    assert.equal((await load('admin')).isRead, false);
    await request('peer', 'POST', threadPath + '/replies', { body: '  ' }, 400);
    await request('peer', 'POST', `${comments(current)}/${id}/replies`, { body: '跨交付' }, 404);
    await request('anon', 'POST', threadPath + '/replies', { body: '回复' }, 401);
    const reply = await request(
      'peer',
      'POST',
      threadPath + '/replies',
      { body: ' 已核对 ', uid: author.id },
      201
    );
    // A read receipt for the original message must not swallow a concurrent reply.
    await request('author', 'PUT', threadPath + '/read', { read: true, lastReply: 0 });
    assert.equal((await load('author')).isRead, false);
    assert.equal((await load('peer')).isRead, true);
    const seen = { read: true, lastReply: reply.id };
    await request('author', 'PUT', `${comments(first.id)}/${keep}/read`, seen, 400);
    await request('author', 'PUT', threadPath + '/read', seen);
    await request('author', 'PUT', threadPath + '/read', { read: false });
    await server.stop();
    const legacyReplies = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      legacyReplies.exec(
        'DROP INDEX replies_by_parent; ALTER TABLE comment_replies DROP COLUMN parentReply'
      );
    } finally {
      legacyReplies.close();
    }
    await server.start();
    const saved = await load('author');
    assert.equal(saved.isRead, false);
    assert.deepEqual(
      saved.replies.map((r) => [r.id, r.uid, r.body, r.parentReply]),
      [[reply.id, peer.id, '已核对', null]]
    );
    await remove('author', first.id, id);
    assert.equal(await load('peer'), undefined);
    const database = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      for (const table of ['comment_replies', 'comment_reads'])
        assert.equal(
          database.prepare(`SELECT count(*) AS n FROM ${table} WHERE comment=?`).get(id).n,
          0
        );
    } finally {
      database.close();
    }
  });
  const retained = await post('author', current, '移除成员后保留');
  const protectedRows = await list('admin', current);

  await t.test('项目管理员不能删除其他在职成员的评论，匿名请求须登录', async () => {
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

  await t.test('降为访客可查看草稿与收到提及，保留本人评论管理权限', async () => {
    await request('admin', 'PATCH', `/projects/${pid}/members/${author.id}`, { role: 'viewer' });
    const privateMention = await post('admin', current, '请 @author 查看此草稿');
    assert.deepEqual(
      (await inbox('author')).map((n) => [n.commentId, n.canView]),
      [[privateMention, true]]
    );
    await remove('admin', current, privateMention);
    await request('author', 'PUT', `${comments(first.id)}/${keep}/read`, { read: true });
    await request(
      'author',
      'POST',
      `${comments(first.id)}/${keep}/replies`,
      { body: '访客回复' },
      201
    );
    await request('author', 'PUT', `${comments(current)}/${recent}/read`, { read: true });
    assert.deepEqual(await list('author', first.id), existing);
    assert.deepEqual(await list('author', current), protectedRows);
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
    await request('author', 'PUT', `${comments(current)}/${retained}/read`, { read: false }, 403);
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

  await t.test('按评论所属项目和当前成员关系授权，移出项目或工作台都保留原讨论', async () => {
    const addMember = (uid, role) =>
      request('admin', 'POST', `/projects/${pid}/members`, { uid, role }, 201);
    await addMember(author.id, 'designer');
    const other = await request('admin', 'POST', '/projects', { name: '另一项目' }, 201);
    const { token } = await request(
      'admin',
      'POST',
      `/projects/${other.id}/invites`,
      { role: 'developer' },
      201
    );
    await request('lead', 'POST', `/invites/${token}/accept`, { name: '另一项目管理员', password });
    const { user: lead } = await request('lead', 'GET', '/session');
    await request('admin', 'PATCH', `/projects/${other.id}/lead`, { uid: lead.id });
    await addMember(lead.id, 'developer');

    const firstThread = await post('author', current, '移出项目后由项目管理员删除');
    const secondThread = await post('author', current, '移出工作台后由项目管理员删除');
    const reply = await request(
      'lead',
      'POST',
      `${comments(current)}/${secondThread}/replies`,
      { body: '确认收到' },
      201
    );
    const readThread = async (user) =>
      (await request(user, 'GET', `${comments(current)}?threads=1`)).find(
        (c) => c.id === secondThread
      );

    await request('admin', 'DELETE', `/projects/${pid}/members/${author.id}`);
    assert.equal((await readThread('lead')).canDelete, false);
    const afterRemoval = await request(
      'lead',
      'POST',
      `${comments(current)}/${secondThread}/replies`,
      { body: '成员离开后的跟进' },
      201
    );
    await remove('lead', current, firstThread, 403);
    assert.equal((await readThread('peer')).canDelete, true);
    await remove('peer', current, firstThread);
    await addMember(author.id, 'designer');
    assert.ok(!(await inbox('author')).some((n) => n.replyId === afterRemoval.id));
    assert.equal((await readThread('peer')).canDelete, false);
    await remove('peer', current, secondThread, 403);

    await request('admin', 'DELETE', `/settings/members/${author.id}`);
    const saved = await readThread('lead');
    assert.equal(saved.canDelete, false);
    assert.equal(saved.author, author.name);
    assert.deepEqual(
      saved.replies.map((r) => r.id),
      [reply.id, afterRemoval.id]
    );
    await remove('lead', current, secondThread, 403);
    await request('admin', 'PATCH', `/projects/${pid}/lead`, { uid: lead.id });
    assert.equal((await readThread('lead')).canDelete, true);
    await remove('lead', current, secondThread);
    assert.equal(await readThread('lead'), undefined);
  });
});
