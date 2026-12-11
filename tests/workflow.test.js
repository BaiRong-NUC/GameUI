import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { service } from './service.js';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { digest } from '../server/infra/storage.js';
import { checkCorrections } from './corrections.js';
import { checkImportScope } from './import-scope.js';
import { fixture } from './fixture.js';

test('项目邀请 → PS 导入 → 按素材去重 → 确认交付 → 历史取件与重启', async (t) => {
  const root = path.resolve('.test-runs');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'run-')),
    files = await fixture(dir),
    data = path.join(dir, 'data');
  const originalHash = files.original && digest(fs.readFileSync(files.original));
  const server = service(data);
  await server.start();
  t.after(server.stop);
  const passwords = {
    admin: 'Local-admin-test12',
    designer: 'Local-artist-test12',
    developer: 'Local-dev-test12',
    viewer: 'Local-view-test12',
    other: 'Local-other-test12'
  };
  const cookies = {};
  async function request(user, route, body, status = 200, raw = false, method) {
    const headers = {};
    if (cookies[user]) headers.Cookie = cookies[user];
    const options = { method: method ?? (body === undefined ? 'GET' : 'POST'), headers };
    if (body !== undefined) {
      if (body instanceof FormData) options.body = body;
      else {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body);
      }
    }
    const r = await fetch(server.url + '/api' + route, options);
    if (r.status !== status)
      assert.fail(`${route} expected ${status}, got ${r.status}: ${await r.text()}`);
    if (r.headers.get('set-cookie')) cookies[user] = r.headers.get('set-cookie').split(';')[0];
    if (raw === 'response') return r;
    return raw ? Buffer.from(await r.arrayBuffer()) : r.json();
  }
  await request('anon', '/projects', undefined, 401);
  await request('admin', '/setup', { name: '管理员', password: passwords.admin });
  await request('other', '/setup', { name: '重复管理员', password: passwords.admin }, 409);
  const { id: pid } = await request('admin', '/projects', { name: '雾岭勘探 · 设计组' }, 201),
    { id: unrelated } = await request('admin', '/projects', { name: '独立项目' }, 201);
  for (const [role, name] of Object.entries({
    designer: '美术验收',
    developer: '研发验收',
    viewer: '访客验收',
    other: '其他项目'
  })) {
    const invite = await request(
      'admin',
      `/projects/${role === 'other' ? unrelated : pid}/invites`,
      { role: role === 'other' ? 'designer' : role },
      201
    );
    await request(role, `/invites/${invite.token}/accept`, { name, password: '' }, 400);
    await request(role, `/invites/${invite.token}/accept`, { name, password: passwords[role] });
    await request(role, `/invites/${invite.token}/accept`, {}, 404);
  }
  for (const role of ['designer', 'developer', 'viewer']) {
    const { projects } = await request(role, '/admin/storage');
    assert.deepEqual(
      projects.map((project) => project.id),
      [pid, unrelated]
    );
  }
  await request('anon', '/admin/storage', undefined, 401);
  await request('anon', '/login', { name: '美术验收', password: '1234567890' }, 401);
  await request('developer', `/projects/${pid}/invites`, { role: 'designer' }, 403);
  function upload(file, note, base, doc) {
    const f = new FormData();
    f.append('archive', new Blob([fs.readFileSync(file)]), '交付.zip');
    if (files.source)
      f.append('source', new Blob([fs.readFileSync(files.source)]), path.basename(files.source));
    f.append('note', note);
    if (doc) {
      f.append('doc', doc);
      f.append('base', base);
    }
    return f;
  }
  const endpoint = `/projects/${pid}/import`;
  async function reviewedImport(data) {
    data.set('intent', 'review');
    const { review } = await request('designer', endpoint, data);
    data.delete('intent');
    const scope = review.scope ?? 'full';
    data.set('scope', scope);
    data.set('reviewToken', review.choices[scope].token);
    return request('designer', endpoint, data);
  }
  await request('developer', endpoint, {}, 403);
  await request('viewer', endpoint, {}, 403);
  const first = await request('designer', endpoint, upload(files.v1, '首版画板与四张游戏切图'));
  const rid = first.id,
    doc = first.doc;
  const repacked = path.join(dir, '重新压缩.zip');
  fs.writeFileSync(repacked, zipSync(unzipSync(fs.readFileSync(files.v1)), { level: 0 }));
  const same = await request('designer', endpoint, upload(repacked, '重复导入'));
  assert.equal(same.id, rid);
  assert.equal(same.duplicate, true);
  const statsPath = `/projects/${pid}/stats`;
  const draftStats = await request('admin', statsPath);
  assert.deepEqual([draftStats.branches, draftStats.releases], [1, 0]);
  assert.ok(draftStats.bytes > 0);
  for (const role of ['developer', 'viewer']) {
    assert.deepEqual(await request(role, statsPath), draftStats);
    const [visible] = await request(role, `/projects/${pid}/documents?canvas=1`);
    assert.equal(visible.releases[0].id, rid);
    assert.equal(visible.boards.length, 2);
    assert.ok(visible.boards.every((b) => !b.canEdit && !b.canDelete));
    assert.equal(visible.canArrange, false);
    assert.equal((await request(role, `/releases/${rid}`)).confirmed, null);
    await request(role, `/releases/${rid}/confirm`, {}, 403);
  }
  await request('other', `/releases/${rid}`, undefined, 403);
  const firstRow = await request('designer', `/releases/${rid}`),
    slices = firstRow.items.filter((i) => i.kind === 'slice'),
    board = firstRow.items.find((i) => i.kind === 'board'),
    a = slices.find((i) => i.key === files.key),
    source = firstRow.items.find((i) => i.kind === 'source');
  assert.equal(slices.length, 4);
  assert.equal(firstRow.items.filter((i) => i.kind === 'board').length, 2);
  assert.ok(board.layers.some((l) => l.type === 'layer'));
  if (files.real) assert.ok(board.layers.some((l) => l.type === 'text'));
  await request('designer', `/releases/${rid}/confirm`, {});
  const v2 = await reviewedImport(upload(files.v2, '调整导航标记配色', rid, doc));
  const secondRow = await request('designer', `/releases/${v2.id}`);
  const mixedStats = await request('admin', statsPath);
  assert.deepEqual([mixedStats.branches, mixedStats.releases], [2, 1]);
  for (const role of ['developer', 'viewer']) {
    assert.deepEqual(await request(role, statsPath), mixedStats);
    const [visible] = await request(role, `/projects/${pid}/documents?canvas=1`);
    assert.deepEqual(
      visible.releases.map((r) => r.id),
      [v2.id, rid]
    );
    assert.ok(visible.boards.some((b) => b.id === board.id));
    const usage = await request(role, `/documents/${doc}/storage`);
    assert.deepEqual(Object.keys(usage.releases), [String(rid), String(v2.id)]);
    assert.ok((await request(role, `/releases/${rid}`)).confirmed);
    await request(role, `/releases/${v2.id}/assets/${board.id}/preview`, undefined, 200, true);
    const history = await request(role, `/releases/${v2.id}/assets/${a.id}/history`);
    assert.equal(history[0].release, v2.id);
    assert.equal(history[0].downloadRelease, null);
    assert.equal(history[1].downloadRelease, role === 'developer' ? rid : null);
    const retained = slices.find((item) => item.id !== a.id);
    const [sameBytes] = await request(role, `/releases/${v2.id}/assets/${retained.id}/history`);
    assert.equal(sameBytes.release, v2.id);
    assert.equal(sameBytes.downloadRelease, role === 'developer' ? rid : null);
    assert.equal(sameBytes.downloadable, role === 'developer');
    const { id } = await request(
      role,
      `/releases/${v2.id}/comments`,
      { board: board.id, x: 1, y: 1, body: '核对草稿' },
      201
    );
    await request(role, `/releases/${v2.id}/comments/${id}/replies`, { body: '已核对' }, 201);
    await request(role, `/releases/${v2.id}/comments/${id}`, undefined, 200, false, 'DELETE');
  }
  assert.deepEqual(
    secondRow.summary.changed.map((i) => i.id),
    [a.id]
  );
  assert.equal(secondRow.summary.added.length + secondRow.summary.removed.length, 0);
  const nums = secondRow.items.filter((i) => i.kind === 'slice').map((i) => i.number);
  assert.deepEqual(nums.sort(), [1, 1, 1, 2]);
  for (const url of [`/releases/${v2.id}/slices.zip`, `/releases/${v2.id}/assets/${a.id}/file`]) {
    await request('developer', url, undefined, 403);
    await request('viewer', url, undefined, 403);
  }
  await request('designer', `/releases/${v2.id}/confirm`, {});
  const reimport = await reviewedImport(upload(files.v2, '重试', v2.id, doc));
  assert.equal(reimport.id, v2.id);
  assert.ok(reimport.duplicate);
  const selectedEntries = unzipSync(fs.readFileSync(files.v2));
  const selectedManifest = JSON.parse(
    strFromU8(selectedEntries['manifest.json']).replace(/^\uFEFF/, '')
  );
  selectedManifest.scope = 'selected';
  selectedManifest.artboards = selectedManifest.artboards.slice(0, 1);
  selectedEntries['manifest.json'] = strToU8(JSON.stringify(selectedManifest));
  const selectedFile = path.join(dir, '仅所选画板.zip');
  fs.writeFileSync(selectedFile, zipSync(selectedEntries));
  const partial = await request(
    'designer',
    endpoint,
    upload(selectedFile, '仅重新导出首个画板', v2.id, doc)
  );
  assert.equal(partial.id, v2.id);
  assert.ok(partial.duplicate);
  await request('designer', endpoint, upload(files.v2, '陈旧草稿', rid, doc), 409);
  const file = (r, i) => `/releases/${r}/assets/${i}/file`,
    preview = `/releases/${v2.id}/assets/${a.id}/preview`;
  for (const [r, p] of [
    [rid, files.v1],
    [v2.id, files.v2]
  ]) {
    const bytes = await request('developer', file(r, a.id), undefined, 200, true),
      archive = unzipSync(fs.readFileSync(p)),
      expected = archive['slices/' + a.path];
    assert.equal(digest(bytes), digest(expected));
  }
  await request('viewer', file(rid, a.id), undefined, 403);
  await request('viewer', `/releases/${rid}/slices.zip`, undefined, 403);
  const webp = await request('viewer', preview, undefined, 200, true);
  assert.equal(webp.toString('ascii', 8, 12), 'WEBP');
  if (source) {
    const composite = await request(
      'viewer',
      `/releases/${rid}/assets/${source.id}/preview`,
      undefined,
      200,
      true
    );
    assert.equal(composite.toString('ascii', 8, 12), 'WEBP');
    await request('developer', file(rid, source.id), undefined, 403);
    await request('viewer', file(rid, source.id), undefined, 403);
    assert.equal(
      digest(await request('designer', file(rid, source.id), undefined, 200, true)),
      digest(fs.readFileSync(files.source))
    );
  }
  assert.equal(
    Object.keys(
      unzipSync(await request('developer', `/releases/${rid}/slices.zip`, undefined, 200, true))
    ).length,
    4
  );
  assert.equal(
    Object.keys(
      unzipSync(
        await request('developer', `/releases/${rid}/slices.zip?ids=${a.id}`, undefined, 200, true)
      )
    ).length,
    1
  );
  const comment = {
    board: board.id,
    x: 42,
    y: 60,
    w: 23,
    h: 20,
    body: '请核对导航标记在地图中的位置'
  };
  await request('viewer', `/releases/${v2.id}/comments`, comment, 201);
  await request('developer', `/releases/${v2.id}/comments`, comment, 201);
  await request(
    'designer',
    `/documents/${doc}/assets/${a.id}`,
    { base: v2.id, note: '修改切图' },
    404
  );
  const bytes = await request('designer', file(rid, a.id), undefined, 200, true);
  const entries = unzipSync(fs.readFileSync(files.v2)),
    manifest = Object.keys(entries).find((n) => n.endsWith('manifest.json')),
    m = JSON.parse(strFromU8(entries[manifest]).replace(/^\uFEFF/, ''));
  m.artboards[1].slices[0].layerId = 99999;
  entries[manifest] = strToU8(JSON.stringify(m));
  const delta = path.join(dir, '增删验收.zip');
  fs.writeFileSync(delta, zipSync(entries));
  const changed = await reviewedImport(upload(delta, '以新图层替换旧图层', v2.id, doc));
  assert.equal(changed.summary.added.length, 1);
  assert.equal(changed.summary.removed.length, 1);
  await server.stop();
  await server.start();
  assert.equal((await request('developer', '/session')).user.name, '研发验收');
  const visible = await request('developer', `/projects/${pid}/documents`);
  assert.deepEqual(
    visible[0].releases.map((r) => r.id),
    [changed.id, v2.id, rid]
  );
  assert.equal((await request('developer', `/releases/${v2.id}/comments`))[0].body, comment.body);
  const history = await request('developer', `/releases/${v2.id}/assets/${a.id}/history`);
  assert.deepEqual(
    history.map((i) => i.number),
    [2, 1]
  );
  assert.equal(history[0].author, '美术验收');
  const standalone = new FormData();
  standalone.set('format', 'image');
  standalone.set('note', '独立源图');
  standalone.set('source', new Blob([bytes]), '导航.png');
  const captured = await request('designer', endpoint, standalone);
  const rasterRow = await request('designer', '/releases/' + captured.id);
  assert.deepEqual(
    rasterRow.items.map((i) => i.kind),
    ['board', 'source']
  );
  assert.equal(rasterRow.items[1].hasPreview, true);
  await request('designer', '/releases/' + captured.id + '/confirm', {});
  await request('developer', file(captured.id, rasterRow.items[1].id), undefined, 403);
  await checkCorrections({
    request,
    data,
    files,
    bytes,
    pid,
    unrelated,
    endpoint,
    rasterRow,
    board,
    firstRow
  });
  await checkImportScope({ request, endpoint, files, data });
  if (originalHash) assert.equal(digest(fs.readFileSync(files.original)), originalHash);
  console.log(
    JSON.stringify({
      fixture: files.real ? '雾岭勘探复制件' : '合成双画板',
      dir,
      project: pid,
      releaseV1: rid,
      releaseV2: v2.id,
      sliceVersions: nums,
      sourceChecked: !!source,
      originalSHA256: originalHash
    })
  );
});
