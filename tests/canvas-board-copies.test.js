import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { writePsdBuffer } from 'ag-psd';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { boardMoveFixture } from './scope-fixture.js';
import { legacyPack } from './legacy-pack.js';
import { service } from './service.js';
import { digest } from '../server/infra/storage.js';

test('复制当前可见单板到目标组，隔离身份并共享可回收的图片', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-board-copy-'));
  const server = service(directory);
  await server.start();
  const db = new DatabaseSync(path.join(directory, 'studio.sqlite'));
  t.after(async () => {
    db.close();
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });
  function client() {
    let cookie = '';
    return async (route, { method = 'GET', body, status = 200, headers = {} } = {}) => {
      if (body && !(body instanceof FormData)) {
        body = JSON.stringify(body);
        headers = { ...headers, 'Content-Type': 'application/json' };
      }
      const res = await fetch(server.url + '/api' + route, {
        method,
        headers: { cookie, ...headers },
        body
      });
      if (![status].flat().includes(res.status))
        assert.fail(`${method} ${route}: ${res.status}, ${await res.text()}`);
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return res.headers.get('content-type')?.includes('json')
        ? res.json()
        : Buffer.from(await res.arrayBuffer());
    };
  }
  const admin = client();
  const post = (body, status = 200) => ({ method: 'POST', body, status });
  await admin('/setup', post({ name: '管理员', password: 'board-copies-test' }));
  const { id: pid } = await admin('/projects', post({ name: '画布' }, 201));
  const { id: foreignPid } = await admin('/projects', post({ name: '另一个项目' }, 201));
  const base = `/projects/${pid}`;
  const boardOp = (ids, action, fields = {}) =>
    admin(base + '/canvas-boards', { method: 'PUT', body: { ids, action, ...fields } });
  const endpoint = base + '/canvas-board-copies';
  const copy = (ids, groupId, requestId, status = 201) =>
    admin(endpoint, post({ ids, groupId, requestId }, status));
  const group = await admin(base + '/groups', post({ name: '目标组' }, 201));
  const foreignGroup = await admin(`/projects/${foreignPid}/groups`, post({ name: '其他组' }, 201));
  const { pack, original, moved, updated } = await boardMoveFixture();
  async function upload(project, slice, previous) {
    const zip = unzipSync(pack(['A', 'B'], 'A', slice, 'full'));
    const manifest = JSON.parse(strFromU8(zip['manifest.json']));
    Object.assign(manifest, {
      schemaVersion: 2,
      documentId: 'copy-fixture',
      designScale: { platform: 'ios', factor: 2 }
    });
    Object.assign(manifest.artboards[0].slices[0], {
      marked: true,
      name: '-h-图标',
      mode: 'tight'
    });
    manifest.artboards[0].layers = [
      { layerId: 110, type: 'shape', name: '图标', x: 0, y: 0, width: 2, height: 2 }
    ];
    const second = manifest.artboards[1];
    second.slices = [
      { ...manifest.artboards[0].slices[0], layerId: 111, file: 'slices/11/111.png' }
    ];
    zip['slices/11/111.png'] = original;
    zip['manifest.json'] = strToU8(JSON.stringify(manifest));
    const form = new FormData();
    form.set('archive', new Blob([zipSync(zip)]), '多板.zip');
    form.set('note', '导入测试画板');
    if (previous) {
      form.set('doc', previous.doc);
      form.set('base', previous.id);
    }
    return admin(`/projects/${project}/import`, post(form));
  }
  const first = await upload(pid, original);
  await admin(`/releases/${first.id}/confirm`, post({}));
  const second = await upload(pid, moved, first);
  await admin(`/releases/${second.id}/confirm`, post({}));
  const head = await legacyPack(directory, second.id, { '配套.png': updated });
  // This older release predates storing the slice marker in items; the ZIP retains it.
  const rawItems = JSON.parse(
    db.prepare('SELECT items FROM releases WHERE id=?').get(head.id).items
  );
  const legacySlice = rawItems.find((i) => i.kind === 'slice' && i.board === '10');
  delete legacySlice.marked;
  delete legacySlice.mode;
  db.prepare('UPDATE releases SET items=? WHERE id=?').run(JSON.stringify(rawItems), head.id);
  const source = await admin(`/releases/${head.id}`);
  const [a, b] = source.items.filter((i) => i.kind === 'board');
  const slice = source.items.find((i) => i.kind === 'slice' && i.board === a.key);
  const other = await upload(foreignPid, original);
  const foreign = (await admin(`/releases/${other.id}`)).items.find((i) => i.kind === 'board');
  await boardOp([a.id], 'rename', { name: '首页' });
  async function newMember(role) {
    const { token } = await admin(base + '/invites', post({ role }, 201));
    const member = client();
    await member(`/invites/${token}/accept`, post({ name: role, password: 'board-test-member' }));
    return member;
  }
  const designer = await newMember('designer');
  const viewer = await newMember('viewer');
  await t.test('校验同项目、上传及目标组权限，拒绝历史缺失或软删除的画板', async () => {
    await viewer(endpoint, post({ ids: [a.id], groupId: null }, 403));
    await designer(endpoint, post({ ids: [a.id], groupId: group.id }, 403));
    await designer(
      `/projects/${foreignPid}/canvas-board-copies`,
      post({ ids: [foreign.id], groupId: null }, 403)
    );
    await copy([a.id, foreign.id], group.id, undefined, 404);
    await copy([a.id], foreignGroup.id, undefined, 404);
    await copy([slice.id], null, undefined, 404);
    await copy([a.id, a.id], null, undefined, 400);
    await copy([a.id], undefined, undefined, 400);
    await copy([], null, undefined, 400);
    const changeItems = db.prepare('UPDATE releases SET items=? WHERE id=?');
    changeItems.run(JSON.stringify(rawItems.filter((i) => i.id !== b.id)), head.id);
    try {
      await copy([b.id], null, undefined, 404);
    } finally {
      changeItems.run(JSON.stringify(rawItems), head.id);
    }
    await boardOp([b.id], 'delete');
    await copy([a.id, b.id], null, undefined, 404);
    assert.equal(db.prepare('SELECT count(*) AS n FROM documents WHERE pid=?').get(pid).n, 1);
  });
  let pasted, extra;
  await t.test('并发重试只创建一次，重新粘贴自动编号，返回独立可管理的草稿', async () => {
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'paste-1' }
    };
    // These parallel requests share the same authenticated client.
    const jobs = await Promise.all(
      [1, 2].map(async () => {
        const response = await designer(endpoint, {
          ...options,
          body: { ids: [a.id], groupId: null },
          status: [200, 201]
        });
        return response;
      })
    );
    assert.deepEqual(jobs[0], jobs[1]);
    const [owned] = jobs[0].boards;
    assert.equal(owned.name, '首页 副本');
    assert.equal(owned.groupId, null);
    await designer(`/releases/${owned.release}/confirm`, post({}));
    const mine = (await designer(base + '/documents?canvas=1')).find((d) => d.id === owned.doc);
    assert.equal(mine.canDelete, true);
    pasted = (await copy([a.id], group.id, 'paste-1')).boards[0];
    assert.equal(pasted.name, '首页 副本');
    assert.deepEqual((await copy([a.id], group.id, 'paste-1', 200)).ids, [pasted.id]);
    await copy([a.id], null, 'paste-1', 409);
    extra = (await copy([a.id], group.id)).boards[0];
    assert.equal(extra.name, '首页 副本 2');
    const copied = (await admin(`/releases/${pasted.release}`)).items;
    assert.deepEqual(
      copied.map((i) => i.kind),
      ['board', 'slice']
    );
    assert.notEqual(copied[0].id, a.id);
    assert.notEqual(copied[0].version, a.version);
    assert.deepEqual(copied[0].layers, a.layers);
    assert.equal(copied[0].layers[0].sliceKey, copied[1].key);
    assert.deepEqual(copied[0].designScale, { platform: 'ios', factor: 2 });
    assert.deepEqual(copied[0].packs, a.packs);
    assert.equal(copied[1].board, copied[0].key);
    assert.equal(copied[1].marked, true);
    assert.equal(copied[1].mode, 'tight');
    assert.deepEqual(
      { ...copied[1], id: slice.id, version: slice.version, number: slice.number },
      slice
    );
    assert.equal(copied[1].number, 1);
    const stored = await admin(`/documents/${pasted.doc}/storage`);
    assert.deepEqual(stored.releases[pasted.release], { bytes: 0, reconstructed: false });
    const docs = await admin(base + '/documents?canvas=1');
    assert.deepEqual(docs.find((d) => d.id === pasted.doc).boards[0].groupIds, [group.id]);
    assert.equal((await admin(`/releases/${first.id}`)).items.find((i) => i.id === a.id).name, 'A');
    await boardOp([owned.id], 'rename', { name: '已移动的副本' });
  });
  await t.test('同文档外的相同 PS key 分开复制；任一写入失败回滚整批及重试记录', async () => {
    const counts = () => [
      ...['documents', 'assets', 'versions', 'releases', 'canvas_board_copy_requests'].map(
        (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n
      ),
      ...db.prepare('SELECT * FROM document_creator_counters ORDER BY pid,uid').all()
    ];
    const ids = [extra.id, a.id];
    const before = counts();
    const setItems = db.prepare('UPDATE releases SET items=? WHERE id=?');
    const invalid = rawItems.map((item) =>
      item.id === slice.id ? { ...item, version: foreign.version } : item
    );
    setItems.run(JSON.stringify(invalid), head.id);
    try {
      await copy(ids, group.id, 'batch', 409);
    } finally {
      setItems.run(JSON.stringify(rawItems), head.id);
    }
    assert.deepEqual(counts(), before);
    const { boards } = await copy(ids, group.id, 'batch');
    assert.deepEqual(
      boards.map((i) => i.sourceId),
      ids
    );
    assert.equal(new Set(boards.map((i) => i.doc)).size, 2);
    assert.deepEqual(
      boards.map((i) => i.name),
      ['首页 副本 2 副本', '首页 副本 3']
    );
  });
  await t.test('旧快照缺少 key 时沿用源文档资产标识，保留切图归属及标记', async () => {
    const legacyItems = structuredClone(rawItems);
    delete legacyItems.find((item) => item.id === a.id).key;
    delete legacyItems.find((item) => item.id === slice.id).key;
    const change = db.prepare('UPDATE releases SET items=? WHERE id=?');
    change.run(JSON.stringify(legacyItems), head.id);
    try {
      const {
        boards: [result]
      } = await copy([a.id], null);
      const {
        items: [board, icon]
      } = await admin(`/releases/${result.release}`);
      assert.equal(board.key, a.key);
      assert.equal(icon.board, board.key);
      assert.equal(icon.key, slice.key);
      assert.equal(icon.mode, 'tight');
    } finally {
      change.run(JSON.stringify(rawItems), head.id);
    }
  });
  async function removeDoc(id) {
    const { token } = await admin(`/documents/${id}/removal`);
    await admin(`/documents/${id}`, { method: 'DELETE', body: { token } });
  }
  await t.test('删除原文档后副本预览、切图包及下载仍可用，删除最后一份引用后回收', async () => {
    const preview = await admin(`/releases/${head.id}/assets/${a.id}/preview`);
    await removeDoc(first.doc);
    const items = (await admin(`/releases/${pasted.release}`)).items;
    assert.deepEqual(
      await admin(`/releases/${pasted.release}/assets/${pasted.id}/preview`),
      preview
    );
    assert.deepEqual(await admin(`/releases/${pasted.release}/assets/${items[1].id}/file`), moved);
    assert.deepEqual(
      await admin(`/releases/${pasted.release}/boards/${pasted.id}/packs/${a.packs[0].id}/files/0`),
      updated
    );
    const last = db.prepare('SELECT max(id) AS n FROM assets').get().n;
    for (const doc of await admin(base + '/documents?canvas=1')) await removeDoc(doc.id);
    await assert.rejects(fs.access(path.join(directory, 'blobs', digest(moved))), {
      code: 'ENOENT'
    });
    await assert.rejects(fs.access(path.join(directory, 'blobs', digest(updated))), {
      code: 'ENOENT'
    });
    await copy([a.id], group.id, 'paste-1', 409);
    const fresh = await upload(pid, moved);
    assert((await admin(`/releases/${fresh.id}`)).items.every((i) => i.id > last));
    await copy([a.id], null, undefined, 404);
  });
  await t.test('旧 PSD 保留普通层预览，按原名恢复切图，缺少组 PNG 的信息随副本保留', async () => {
    const pixel = { width: 1, height: 1, data: Uint8Array.of(155, 85, 203, 255) };
    const bytes = writePsdBuffer({
      ...pixel,
      imageData: pixel,
      children: [
        { id: 41, name: '星星', imageData: pixel },
        {
          id: 42,
          name: '按钮',
          children: [
            { id: 43, name: '底色', imageData: pixel },
            { id: 44, name: '-slice-', imageData: pixel }
          ]
        }
      ]
    });
    const form = new FormData();
    form.set('source', new Blob([bytes]), '旧版布局.psd');
    form.set('format', 'image');
    const { id } = await admin(base + '/import', post(form));
    const snapshot = db.prepare('SELECT items FROM releases WHERE id=?');
    const items = JSON.parse(snapshot.get(id).items);
    const board = items.find((i) => i.kind === 'board');
    const slices = items.filter((i) => i.kind === 'slice');
    delete board.reviewMarkedOnly;
    for (const slice of slices) {
      delete slice.marked;
      delete slice.mode;
    }
    board.layers.find((l) => l.layerId === 41).name = '-h-星星';
    board.layers.find((l) => l.layerId === 42).name = '-s-按钮';
    const stored = JSON.stringify(items);
    db.prepare('UPDATE releases SET items=? WHERE id=?').run(stored, id);
    async function verify(release) {
      const { items } = await admin(`/releases/${release}`);
      const board = items.find((i) => i.kind === 'board');
      assert.equal(board.reviewMarkedOnly, true);
      assert.deepEqual(
        board.layers.filter((l) => l.missingMarkedSlice).map((l) => l.name),
        ['按钮']
      );
      assert.deepEqual(
        board.layers.filter((l) => l.helper).map((l) => l.layerId),
        [44]
      );
      const marked = items.filter((i) => i.kind === 'slice' && i.marked);
      assert.deepEqual(
        marked.map((i) => [i.key, i.name, i.mode]),
        [['41', '星星', 'tight']]
      );
      assert.deepEqual(Object.keys(unzipSync(await admin(`/releases/${release}/slices.zip`))), [
        marked[0].path
      ]);
      const plain = items.find((i) => i.key === '43');
      await admin(`/releases/${release}/assets/${plain.id}/preview`);
      await admin(`/releases/${release}/assets/${plain.id}/file`, { status: 400 });
      assert.equal(
        (await admin(`/releases/${release}/assets/${plain.id}/history`))[0].downloadable,
        false
      );
    }
    await verify(id);
    const {
      boards: [copied]
    } = await copy([board.id], null);
    await verify(copied.release);
    assert.equal(snapshot.get(id).items, stored);
  });
});
