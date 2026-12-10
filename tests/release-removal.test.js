import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import sharp from 'sharp';
import { writePsdBuffer } from 'ag-psd';
import { legacyPack } from './legacy-pack.js';
import { digest } from '../server/infra/storage.js';
import { service } from './service.js';

test('逐版删除交付、全库文件引用和故障恢复', async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'gameui-removal-'));
  const server = service(data),
    otherServer = service(data);
  await server.start();
  const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
  t.after(async () => {
    db.close();
    await server.stop();
    await otherServer.stop();
    fs.rmSync(data, { recursive: true, force: true });
  });
  const cookies = {};
  async function send(route, method = 'GET', body, user = 'admin', host = server) {
    const headers = { Cookie: cookies[user] || '' };
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(host.url + '/api' + route, { method, headers, body });
    if (res.headers.has('set-cookie')) cookies[user] = res.headers.get('set-cookie').split(';')[0];
    return res;
  }
  async function ok(...args) {
    const res = await send(...args);
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify(json));
    return json;
  }
  const password = 'Test-release-removal-12';
  await ok('/setup', 'POST', { name: '工作台负责人', password });
  const project = async (name) => (await ok('/projects', 'POST', { name })).id;
  const pid = await project('设计项目'),
    other = await project('其他项目');
  async function image(color) {
    return sharp({ create: { width: 24, height: 20, channels: 4, background: color } })
      .png()
      .toBuffer();
  }
  const [red, blue, green, yellow, pink, orange] = await Promise.all(
    ['red', 'blue', 'green', 'yellow', 'pink', 'orange'].map(image)
  );
  const blob = (hash) => path.join(data, 'blobs', hash);
  const exists = (bytes) => fs.existsSync(blob(digest(bytes)));
  async function upload(project, bytes, doc, base = 0, filename = '图鉴.png') {
    const form = new FormData();
    form.set('format', 'image');
    form.set('source', new Blob([bytes]), filename);
    form.set('note', '更新图鉴');
    if (doc) {
      form.set('doc', doc);
      form.set('base', base);
    }
    return ok(`/projects/${project}/import`, 'POST', form);
  }
  const release = (id) => ok(`/releases/${id}`);
  const review = (id) => ok(`/releases/${id}/removal`);
  const remove = (id, token, host) => send(`/releases/${id}`, 'DELETE', { token }, 'admin', host);
  const confirm = (id) => ok(`/releases/${id}/confirm`, 'POST', {});
  const board = (row) => row.items.find((i) => i.kind === 'board');
  const first = await upload(pid, red),
    doc = first.doc;
  await confirm(first.id);
  const second = await upload(pid, blue, doc, first.id);
  await confirm(second.id);
  const third = await legacyPack(data, second.id, {
    '独占.png': yellow,
    '共享.png': pink,
    '再次使用.png': orange
  });
  await confirm(third.id);
  const fourth = await upload(pid, green, doc, third.id);
  const otherFirst = await upload(other, red);
  await confirm(otherFirst.id);
  const otherPack = await legacyPack(data, otherFirst.id, { '跨项目.png': pink });
  await confirm(otherPack.id);
  const protectedSnapshot = await release(otherPack.id);
  const addComment = async (id) =>
    ok(`/releases/${id}/comments`, 'POST', {
      board: board(await release(id)).id,
      x: 1,
      y: 1,
      body: '标注'
    });
  await addComment(fourth.id);
  await addComment(third.id);
  // Simulate opening a populated pre-removal database, including its initial-import mappings.
  await server.stop();
  // The older schema allowed a pending draft to have a later draft.
  db.prepare('UPDATE releases SET confirmed=NULL,confirmer=NULL WHERE id=?').run(third.id);
  db.exec('ALTER TABLE releases DROP COLUMN parentNumber');
  db.exec('ALTER TABLE releases DROP COLUMN displayName');
  db.exec(
    'DROP TRIGGER remember_draft_base; DROP TABLE draft_comparison_bases; DROP TABLE retired_maxima; DROP TABLE pending_blob_removals'
  );
  await server.start();
  await otherServer.start();
  assert.equal((await release(third.id)).parentNumber, second.number);

  await t.test('待确认草稿阻止再次导入，旧素材及挂包写入接口已移除', async () => {
    const row = await release(fourth.id);
    const endpoint = `/projects/${pid}/import`;
    for (const base of [fourth.id, second.id]) {
      const form = new FormData();
      form.set('doc', doc);
      form.set('base', base);
      form.set('head', fourth.id);
      form.set('format', 'image');
      form.set('note', '提交修改稿');
      form.set('source', new Blob([orange]), '图鉴.png');
      const response = await send(endpoint, 'POST', form);
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, /V4 草稿待确认/);
      const change = await send(`/documents/${doc}/assets/${board(row).id}`, 'POST', {
        base,
        head: fourth.id,
        name: '修改画板名称',
        note: '修改名称'
      });
      assert.equal(change.status, 404);
    }
    const pack = await send(
      `/releases/${fourth.id}/boards/${board(row).id}/packs`,
      'POST',
      new FormData()
    );
    assert.equal(pack.status, 404);
    assert.equal(
      db.prepare('SELECT count(*) AS count FROM releases WHERE doc=?').get(doc).count,
      4
    );
  });

  await t.test('全局身份与项目角色独立，确认范围由服务端复核', async () => {
    const revision = () => db.prepare('PRAGMA data_version').get().data_version;
    const before = revision();
    assert.deepEqual((await review(first.id)).affected, [2]);
    const preview = await review(second.id);
    assert.equal(revision(), before);
    assert.deepEqual(preview.affected, [3, 4]);
    assert.equal(preview.comparisonBaseAfter, 1);
    assert.equal(preview.file, '图鉴.png');
    assert.equal(preview.confirmed, true);
    for (const role of ['designer', 'developer', 'viewer', 'owner']) {
      const { token } = await ok(`/projects/${pid}/invites`, 'POST', {
        role: role === 'owner' ? 'viewer' : role
      });
      await ok(`/invites/${token}/accept`, 'POST', { name: role, password }, role);
      if (role === 'owner')
        db.prepare(
          "UPDATE members SET role='owner' WHERE uid=(SELECT id FROM users WHERE name='owner')"
        ).run();
      if (role === 'owner') {
        assert.equal(
          (await send(`/releases/${second.id}/removal`, 'GET', undefined, role)).status,
          200
        );
        assert.equal(
          (await send(`/releases/${otherFirst.id}/removal`, 'GET', undefined, role)).status,
          403
        );
        continue;
      }
      for (const [suffix, method] of [
        ['/removal', 'GET'],
        ['', 'DELETE']
      ]) {
        const resp = await send(
          `/releases/${second.id}${suffix}`,
          method,
          method === 'DELETE' ? { admin: 1, token: preview.token } : undefined,
          role
        );
        assert.equal(resp.status, 403);
      }
    }
    assert.equal(
      (await send(`/releases/${second.id}`, 'DELETE', { token: preview.token }, 'anon')).status,
      401
    );
    const comment = await addComment(second.id);
    assert.equal((await remove(second.id, preview.token)).status, 409);
    const changed = await review(second.id);
    assert.equal(changed.comments, 1);
    await ok(`/releases/${second.id}/comments/${comment.id}`, 'DELETE');
    await addComment(second.id);
    assert.equal((await remove(second.id, changed.token)).status, 409);
    assert.equal((await remove(first.id, (await review(second.id)).token)).status, 409);
  });
  await t.test('旧版名称可独立持久化，沿用逐版权限，过期改名和删除请求冲突', async () => {
    const route = `/releases/${second.id}`;
    const before = await release(second.id);
    assert.equal(before.displayName, null);
    const storage = await ok(`/documents/${doc}/storage`);
    const { token } = await review(second.id);
    for (const role of ['designer', 'developer', 'viewer', 'anon']) {
      const result = await send(route, 'PATCH', { displayName: '越权', admin: 1 }, role);
      assert.equal(result.status, role === 'anon' ? 401 : 403);
    }
    for (const displayName of ['', '  ', '长'.repeat(121), 1])
      assert.equal((await send(route, 'PATCH', { displayName })).status, 400);
    const name = '登录页定稿';
    await ok(route, 'PATCH', { displayName: ` ${name} ` }, 'owner');
    assert.equal(
      (await send(route, 'PATCH', { displayName: '旧窗口', previous: null })).status,
      409
    );
    assert.equal((await remove(second.id, token)).status, 409);
    await server.stop();
    await server.start();
    assert.deepEqual(await release(second.id), { ...before, displayName: name });
    const documents = await ok(`/projects/${pid}/documents`, 'GET', undefined, 'viewer');
    assert.equal(documents[0].releases.find((r) => r.id === second.id).displayName, name);
    assert.deepEqual(await ok(`/documents/${doc}/storage`), storage);
    await ok(route, 'PATCH', { previous: name, displayName: '已验收' });
    assert.equal((await review(second.id)).displayName, '已验收');
    assert.equal(
      (await send(`/releases/${otherFirst.id}`, 'PATCH', { displayName: name }, 'owner')).status,
      403
    );
  });
  await t.test('并发删除中间确认版，仅一次生效，保留后版共享蓝图和标注', async () => {
    const { token } = await review(second.id);
    const statuses = await Promise.all(
      [server, otherServer].map(async (host) => (await remove(second.id, token, host)).status)
    );
    assert.deepEqual(statuses.sort(), [200, 404]);
    assert.equal((await release(fourth.id)).comparisonBase.id, first.id);
    assert.equal((await release(third.id)).comparisonBase.id, first.id);
    assert.equal(
      (await send(`/releases/${fourth.id}/confirm`, 'POST', { comparisonBase: second.id })).status,
      409
    );
    assert.equal((await ok(`/releases/${fourth.id}/comments`)).length, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM comments WHERE release=?').get(second.id).n, 0);
    assert.ok(exists(blue));
    assert.ok(
      (await send(`/releases/${third.id}/assets/${board(await release(third.id)).id}/preview`)).ok
    );
  });
  await t.test('草稿删除失败全量回滚，提交后独占源稿、预览、包回收并保护跨项目包引用', async () => {
    const { token } = await review(third.id);
    const row = await release(third.id);
    const source = row.items.find((i) => i.kind === 'source');
    const previewHash = db
      .prepare('SELECT hash FROM source_previews WHERE version=?')
      .get(source.version).hash;
    db.exec(
      "CREATE TRIGGER reject_version_removal BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT,'test rollback'); END"
    );
    assert.equal((await remove(third.id, token)).status, 500);
    db.exec('DROP TRIGGER reject_version_removal');
    assert.deepEqual(await release(third.id), row);
    assert.equal((await ok(`/releases/${third.id}/comments`)).length, 1);
    assert.ok(exists(blue) && exists(yellow) && fs.existsSync(blob(previewHash)));
    // Simulate an OS unlink failure without relying on Windows share modes or root privileges.
    const blocked = [yellow, orange].map((bytes) => blob(digest(bytes)));
    for (const file of blocked) {
      fs.renameSync(file, file + '.held');
      fs.mkdirSync(file);
    }
    const result = await remove(third.id, token);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).cleanupPending, true);
    assert.equal(exists(blue), false);
    assert.equal(fs.existsSync(blob(previewHash)), false);
    assert.equal(
      db.prepare('SELECT id FROM board_packs WHERE id=?').get(board(row).packs[0].id),
      undefined
    );
    assert.ok(exists(pink));
    for (const file of blocked) {
      fs.rmdirSync(file);
      fs.renameSync(file + '.held', file);
    }
    await upload(other, orange);
    await server.stop();
    await server.start();
    assert.equal(exists(yellow), false);
    assert.ok(exists(orange));
    assert.equal(db.prepare('SELECT count(*) n FROM pending_blob_removals').get().n, 0);
    const pack = board(protectedSnapshot).packs[0];
    const bytes = await send(
      `/releases/${otherPack.id}/boards/${board(protectedSnapshot).id}/packs/${pack.id}/files/0`
    );
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), pink);
  });
  await t.test('删除最新版和唯一版后重启，原文件从 V1 开始且旧请求无法触及新版本', async () => {
    const oldAsset = board(await release(fourth.id));
    assert.equal((await remove(fourth.id, (await review(fourth.id)).token)).status, 200);
    assert.equal((await ok(`/projects/${pid}/documents`))[0].releases[0].id, first.id);
    const { token, latestAfter } = await review(first.id);
    assert.equal(latestAfter, null);
    assert.equal((await remove(first.id, token)).status, 200);
    assert.deepEqual((await ok(`/projects/${pid}/documents`))[0].releases, []);
    assert.deepEqual(await ok(`/projects/${pid}/documents`, 'GET', undefined, 'viewer'), []);
    assert.equal(db.prepare('SELECT * FROM initial_imports WHERE doc=?').get(doc), undefined);
    assert.ok(exists(red));
    assert.deepEqual(await release(otherPack.id), protectedSnapshot);
    const source = protectedSnapshot.items.find((i) => i.kind === 'source');
    const preview = await send(`/releases/${otherPack.id}/assets/${source.id}/preview`);
    assert.equal(preview.status, 200);
    assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).format, 'webp');
    await server.stop();
    await server.start();
    const next = await upload(pid, green, doc);
    assert.equal(next.number, 1);
    assert.ok(next.id > otherPack.id);
    const asset = board(await release(next.id));
    assert.ok(asset.number > oldAsset.number && asset.version > oldAsset.version);
    assert.equal((await remove(first.id, token)).status, 404);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    // Delete the global maximum too: its stable URL must never resolve to a later revision.
    assert.equal((await remove(next.id, (await review(next.id)).token)).status, 200);
    const fresh = await upload(pid, blue, doc);
    assert.equal(fresh.number, 1);
    assert.ok(fresh.id > next.id);
    assert.equal((await send(`/releases/${next.id}`)).status, 404);
    assert.equal((await release(fresh.id)).comparisonBase, null);
  });
  await t.test('新版导入沿用旧包，删除最后引用后回收文件', async () => {
    const original = board(protectedSnapshot);
    const alias = await upload(other, red, otherFirst.doc, otherPack.id, '新版画板.png');
    const pack = original.packs[0].id;
    assert.equal(board(await release(alias.id)).packs[0].id, pack);
    assert.equal((await remove(otherPack.id, (await review(otherPack.id)).token)).status, 200);
    const url = `/releases/${alias.id}/boards/${original.id}/packs/${pack}/files/0`;
    assert.deepEqual(Buffer.from(await (await send(url)).arrayBuffer()), pink);
    assert.equal((await remove(alias.id, (await review(alias.id)).token)).status, 200);
    assert.equal(exists(pink), false);
    assert.equal((await send(url)).status, 404);
  });
  await t.test('删除最新 V2 后从 V1 重新导入仍是 V2，旧地址失效', async () => {
    const projectId = await project('重新导入');
    const first = await upload(projectId, red);
    await confirm(first.id);
    const second = await upload(projectId, blue, first.doc, first.id);
    assert.equal(second.number, 2);
    assert.equal((await remove(second.id, (await review(second.id)).token)).status, 200);
    const replacement = await upload(projectId, green, first.doc, first.id);
    assert.equal(replacement.number, 2);
    assert.equal((await release(replacement.id)).parentNumber, 1);
    assert.notEqual(replacement.id, second.id);
    assert.equal((await send(`/releases/${second.id}`)).status, 404);
  });
  await t.test('旧库中已有更新的确认版时仍可处理遗留草稿', async () => {
    const p = await project('旧版待确认草稿');
    const old = await upload(p, red);
    await confirm(old.id);
    const latest = await upload(p, blue, old.doc, old.id);
    await confirm(latest.id);
    db.prepare('UPDATE releases SET confirmed=NULL,confirmer=NULL WHERE id=?').run(old.id);
    await assert.rejects(upload(p, green, old.doc, latest.id), /V1 草稿待确认/);
    await ok(`/releases/${old.id}/confirm`, 'POST', { comparisonBase: null });
    assert.ok((await release(old.id)).confirmed);
    assert.equal((await upload(p, green, old.doc, latest.id)).number, 3);
  });
  await t.test('确认草稿同时校验显式底本和旧页面省略的底本', async () => {
    const projectId = await project('跨升级发布');
    async function rejectBase(id, body) {
      const response = await send(`/releases/${id}/confirm`, 'POST', body);
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, /刷新页面并重新核对/);
      assert.equal((await release(id)).confirmed, null);
    }
    const v1 = await upload(projectId, red);
    await rejectBase(v1.id, { comparisonBase: 0 });
    await ok(`/releases/${v1.id}/confirm`, 'POST', { comparisonBase: null });
    const v2 = await upload(projectId, blue, v1.doc, v1.id);
    await confirm(v2.id);
    const v3 = await upload(projectId, green, v1.doc, v2.id);
    assert.equal((await release(v3.id)).comparisonBase.id, v2.id);
    const drop = async (id) =>
      assert.equal((await remove(id, (await review(id)).token)).status, 200);
    await drop(v2.id);
    for (const body of [
      undefined,
      {},
      { comparisonBase: null },
      { comparisonBase: v2.id },
      { comparisonBase: String(v1.id) }
    ])
      await rejectBase(v3.id, body);
    // The first removal-capable build did not record which base a draft had seen.
    await server.stop();
    db.exec('DROP TRIGGER remember_draft_base; DROP TABLE draft_comparison_bases');
    await server.start();
    await rejectBase(v3.id, {});
    const reviewed = (await release(v3.id)).comparisonBase.id;
    assert.equal(reviewed, v1.id);
    await ok(`/releases/${v3.id}/confirm`, 'POST', { comparisonBase: reviewed });
    const v4 = await upload(projectId, red, v1.doc, v3.id);
    await drop(v4.id);
    const v5 = await upload(projectId, blue, v1.doc, v3.id);
    await confirm(v5.id);
    const v6 = await upload(projectId, green, v1.doc, v5.id);
    for (const id of [v5.id, v3.id, v1.id]) await drop(id);
    assert.equal((await release(v6.id)).comparisonBase, null);
    await rejectBase(v6.id, {});
    await ok(`/releases/${v6.id}/confirm`, 'POST', { comparisonBase: null });
  });
  await t.test('从旧版导入使用选定快照，文件删除核对全部版本', async () => {
    const p = await project('历史底本');
    const first = await upload(p, red);
    await confirm(first.id);
    const second = await upload(p, blue, first.doc, first.id);
    await confirm(second.id);
    const original = await release(first.id);
    const route = `/documents/${first.doc}`;
    const removal = await ok(route + '/removal');
    const data = new FormData();
    data.set('doc', first.doc);
    data.set('base', first.id);
    data.set('head', second.id);
    data.set('note', '从 V1 重建');
    data.set('format', 'image');
    data.set('source', new Blob([red]), '图鉴.png');
    const third = await ok(`/projects/${p}/import`, 'POST', data);
    assert.equal(third.number, 3);
    assert.deepEqual((await release(third.id)).items, original.items);
    assert.equal((await release(third.id)).sourceNumber, 1);
    assert.equal(original.parentNumber, 0);
    assert.equal((await release(second.id)).parentNumber, 1);
    assert.equal((await release(third.id)).parentNumber, 1);
    assert.equal((await send(route, 'DELETE', { token: removal.token })).status, 409);
    await confirm(third.id);
    const fourth = await upload(p, green, first.doc, third.id);
    const impact = await review(first.id);
    assert.deepEqual(impact.children, [2, 3]);
    assert.equal((await remove(first.id, impact.token)).status, 200);
    assert.equal((await release(second.id)).parentNumber, 0);
    assert.equal((await release(third.id)).parentNumber, 0);
    assert.equal((await release(fourth.id)).parentNumber, 3);
    assert.equal(
      (await send(route, 'DELETE', { token: (await ok(route + '/removal')).token })).status,
      200
    );
    assert.equal((await send(`/releases/${first.id}`)).status, 404);
    assert.ok(exists(red));
    assert.ok((await upload(p, red)).doc > first.doc);
  });
  await t.test('删除第二份设计后重新导入，搜索结果仍显示当前创建者的第二份文件', async () => {
    const p = await project('文件显示序号');
    await upload(p, red);
    const second = await upload(p, blue, undefined, 0, 'second.png');
    const route = `/documents/${second.doc}`;
    await ok(route, 'DELETE', { token: (await ok(route + '/removal')).token });
    const replacement = await upload(p, blue, undefined, 0, 'second.png');
    const [match] = await ok(`/projects/${p}/documents?q=second`);
    assert.equal(match.id, replacement.doc);
    assert.notEqual(match.id, second.doc);
    assert.equal(match.creatorPosition, 2);
  });
  await t.test('存储统计区分本次写入、跨文件复用和旧版本回算', async () => {
    const p = await project('交付存储');
    const bytes = await image('#2852ac');
    const first = await upload(p, bytes);
    const route = `/documents/${first.doc}/storage`;
    const usage = await ok(route);
    assert.ok(usage.total >= bytes.length);
    assert.deepEqual(usage.releases[first.id], { bytes: usage.total, reconstructed: false });
    await confirm(first.id);
    const shared = await upload(other, bytes);
    const sharedUsage = await ok(`/documents/${shared.doc}/storage`);
    assert.equal(sharedUsage.total, usage.total);
    assert.equal(sharedUsage.releases[shared.id].bytes, 0);
    const second = await upload(p, green, first.doc, first.id);
    const merged = await ok(route);
    assert.ok(merged.total > usage.total);
    db.prepare('DELETE FROM release_storage WHERE release=?').run(second.id);
    assert.deepEqual((await ok(route)).releases[second.id], {
      bytes: merged.total - usage.total,
      reconstructed: true
    });
    assert.equal((await remove(second.id, (await review(second.id)).token)).status, 200);
    assert.deepEqual(await ok(route), usage);
  });
  await t.test('整项目删除检查管理员、名称和范围，保全其他项目共用的文件', async () => {
    const name = '待删除的设计项目';
    const p = await project(name),
      route = `/projects/${p}`;
    const first = await upload(p, red);
    await confirm(first.id);
    const exclusive = await image('#b1a064');
    const draft = await upload(p, exclusive, first.doc, first.id);
    const group = await ok(route + '/groups', 'POST', { name: '场景' });
    await ok(route + '/groups', 'POST', { name: '室内', parentId: group.id });
    const invite = await ok(route + '/invites', 'POST', { role: 'designer' });
    await ok(
      `/invites/${invite.token}/accept`,
      'POST',
      { name: '删除测试负责人', password },
      'lead'
    );
    const { user } = await ok('/session', 'GET', undefined, 'lead');
    await ok(route + '/lead', 'PATCH', { uids: [user.id] });
    const { token } = await ok(route + '/removal');
    assert.equal((await send(route + '/removal', 'GET', undefined, 'lead')).status, 403);
    assert.equal((await send(route, 'DELETE', { token, name }, 'lead')).status, 403);
    assert.equal((await send(route, 'DELETE', { name })).status, 409);
    assert.equal((await send(route, 'DELETE', { token, name: '错误名称' })).status, 400);
    await addComment(draft.id);
    assert.equal((await send(route, 'DELETE', { token, name })).status, 409);
    const current = await ok(route + '/removal');
    assert.deepEqual(
      [current.groups, current.documents, current.versions, current.comments],
      [2, 1, 2, 1]
    );
    await ok(route, 'DELETE', { token: current.token, name });
    assert.equal((await send(`/releases/${draft.id}`)).status, 404);
    assert.equal((await send(route)).status, 404);
    assert.equal(exists(exclusive), false);
    assert.ok(exists(red));
    assert.ok((await project(name)) > p);
    assert.equal((await send(route, 'DELETE', { token: current.token, name })).status, 404);
  });
  await t.test('大 PSD 局部修改复用旧源稿分块，删除底本后仍可取回完整字节', async () => {
    const width = 1024,
      height = 768;
    const pixels = new Uint8ClampedArray(width * height * 4);
    let seed = 12345;
    for (let i = 0; i < pixels.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels.set([seed >>> 24, (seed >>> 16) & 255, (seed >>> 8) & 255, 255], i);
    }
    function layered(name, red) {
      const image = pixels.slice(),
        badge = new Uint8ClampedArray([red, 50, 73, 255]);
      image.set(badge, 0);
      return writePsdBuffer({
        width,
        height,
        imageData: { width, height, data: image },
        children: [
          { name: '底图', imageData: { width, height, data: pixels } },
          { name, imageData: { width: 1, height: 1, data: badge } }
        ]
      });
    }
    const before = layered('按钮', 80),
      after = layered('更新后的按钮图层', 155);
    const p = await project('源稿去重'),
      name = '任务.psd';
    const first = await upload(p, before, undefined, 0, name);
    const source = (await release(first.id)).items.find((i) => i.kind === 'source');
    const route = (id) => `/releases/${id}/assets/${source.id}/file`;
    const stored = () =>
      db.prepare('SELECT coalesce(sum(length(bytes)),0) AS size FROM source_chunks').get().size;
    const firstSize = stored();
    const firstUsage = await ok(`/documents/${first.doc}/storage`);
    // Model a pre-upgrade source that exists only as a full blob.
    fs.writeFileSync(blob(digest(before)), before);
    db.prepare('DELETE FROM source_manifests WHERE hash=?').run(digest(before));
    assert.equal(
      digest(Buffer.from(await (await send(route(first.id))).arrayBuffer())),
      digest(before)
    );
    await confirm(first.id);
    const second = await upload(p, after, first.doc, first.id, name);
    const added = stored() - firstSize;
    const usage = await ok(`/documents/${first.doc}/storage`);
    assert.equal(usage.total - firstUsage.total, usage.releases[second.id].bytes);
    assert.ok(usage.releases[second.id].bytes >= added);
    assert.ok(added > 0 && added < after.length / 4, `新增分块字节 ${added} / ${after.length}`);
    t.diagnostic(
      `单层修改：V2 源稿 ${after.length} 字节，新增唯一分块 ${added} 字节（不含索引和预览）`
    );
    assert.equal(exists(before), false);
    for (const [version, bytes] of [
      [first, before],
      [second, after]
    ]) {
      const response = await send(route(version.id));
      assert.equal(response.status, 200);
      assert.equal(digest(Buffer.from(await response.arrayBuffer())), digest(bytes));
    }
    const part = await fetch(server.url + '/api' + route(second.id), {
      headers: { Cookie: cookies.admin, Range: 'bytes=31000-164000' }
    });
    assert.equal(part.status, 206);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), after.subarray(31000, 164001));
    const sizeBeforeReuse = stored();
    await confirm(second.id);
    const restored = await upload(p, before, first.doc, second.id, name);
    assert.notEqual(restored.id, second.id);
    assert.equal(stored(), sizeBeforeReuse);
    assert.equal((await remove(restored.id, (await review(restored.id)).token)).status, 200);
    assert.equal((await remove(first.id, (await review(first.id)).token)).status, 200);
    assert.equal(
      digest(Buffer.from(await (await send(route(second.id))).arrayBuffer())),
      digest(after)
    );
    assert.equal((await remove(second.id, (await review(second.id)).token)).status, 200);
    assert.equal(stored(), 0);
  });
});
