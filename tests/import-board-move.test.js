import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { boardMoveFixture } from './scope-fixture.js';
import { service } from './service.js';

test('局部导入保护包外画板的 PS 切图', async (t) => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-board-move-')),
    server = service(data);
  t.after(async () => {
    await server.stop();
    await fs.rm(data, { recursive: true, force: true });
  });
  await server.start();
  let cookie;
  async function request(route, body, status = 200) {
    const headers = cookie ? { Cookie: cookie } : {};
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await fetch(server.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers,
      body
    });
    if (response.status !== status)
      assert.fail(`${route} expected ${status}, got ${response.status}: ${await response.text()}`);
    if (response.headers.has('set-cookie'))
      cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  }
  await request('/setup', { name: '测试管理员', password: 'Local-board-12345' });
  const { id: pid } = await (await request('/projects', { name: '局部导入测试' }, 201)).json();
  async function upload(bytes, fields = {}, status) {
    const form = new FormData();
    form.set('archive', new Blob([bytes]), '跨板.zip');
    form.set('note', '画板归属回归');
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return (await request(`/projects/${pid}/import`, form, status)).json();
  }
  const { pack, original, moved, updated } = await boardMoveFixture();
  const first = await upload(pack(['A', 'B'], 'B', original)),
    base = { doc: first.doc, base: first.id },
    legacy = pack(['A'], 'A', moved),
    selected = pack(['A'], 'A', moved, 'selected'),
    publish = (rid) => request(`/releases/${rid}/confirm`, {});
  await publish(first.id);
  const row = async (rid) => (await request(`/releases/${rid}`)).json();
  const asset = (await row(first.id)).items.find((i) => i.kind === 'slice' && i.key === '110');
  async function snapshot(rid, boards, owner, bytes) {
    const { items, confirmed } = await row(rid);
    assert.ok(confirmed);
    assert.deepEqual(
      items
        .filter((i) => i.kind === 'board')
        .map((i) => i.key)
        .sort(),
      boards
    );
    const name = `${owner}/110.png`;
    assert.deepEqual(
      items.filter((i) => i.kind === 'slice').map((i) => [i.id, i.key, i.board, i.path]),
      [[asset.id, '110', owner, name]]
    );
    const download = async (url) =>
      Buffer.from(await (await request(`/releases/${rid}/${url}`)).arrayBuffer());
    assert.deepEqual(await download(`assets/${asset.id}/file`), bytes);
    const zip = unzipSync(await download('slices.zip'));
    assert.deepEqual(Object.keys(zip), [name]);
    assert.deepEqual(Buffer.from(zip[name]), bytes);
  }
  async function inventory() {
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'), { readOnly: true });
    try {
      const tables = [
        'documents',
        'releases',
        'assets',
        'versions',
        'source_previews',
        'initial_imports'
      ];
      const blobs = path.join(data, 'blobs');
      const names = (await fs.readdir(blobs)).sort();
      return {
        rows: tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()),
        blobs: await Promise.all(
          names.map(async (name) => [name, await fs.readFile(path.join(blobs, name))])
        )
      };
    } finally {
      db.close();
    }
  }
  const before = await inventory(),
    conflict = /#110.*B.*A.*一起导出/;
  async function unchanged() {
    assert.deepEqual(await inventory(), before);
    await snapshot(first.id, ['10', '11'], '11', original);
  }
  await t.test('显式 selected 预检说明源板与目标板', async () => {
    const denied = await upload(selected, { ...base, intent: 'review' }, 409);
    assert.match(denied.error, conflict);
    await unchanged();
  });
  await t.test('旧包手选局部在预检和保存均阻断', async () => {
    const { review } = await upload(legacy, { ...base, intent: 'review' });
    assert.match(review.choices.selected.error, conflict);
    assert.ok(review.choices.full.token);
    const chosen = await upload(legacy, { ...base, intent: 'review', scope: 'selected' }, 409);
    assert.equal(chosen.error, review.choices.selected.error);
    const denied = await upload(
      legacy,
      { ...base, scope: 'selected', reviewToken: review.choices.selected.token },
      409
    );
    assert.equal(denied.error, review.choices.selected.error);
    await unchanged();
  });
  await t.test('绕过预检直接保存和重试均零写入', async () => {
    for (let i = 0; i < 2; i++) {
      assert.match((await upload(selected, base, 409)).error, conflict);
      await unchanged();
    }
  });
  await t.test('双板局部、同板更新、明确 full 与历史取件', async () => {
    const bOnly = pack(['B'], 'B', updated),
      preflight = (bytes, target) => upload(bytes, { ...target, intent: 'review' }),
      earlier = (await preflight(bOnly, base)).review.choices.selected;
    assert.equal(earlier.error, undefined);
    async function reviewedSave(bytes, prior) {
      const target = { doc: first.doc, base: prior },
        { review } = await preflight(bytes, target),
        choice = review.choices[review.scope];
      assert.equal(choice.error, undefined);
      return upload(bytes, { ...target, scope: review.scope, reviewToken: choice.token });
    }
    const dual = await reviewedSave(pack(['A', 'B'], 'A', moved, 'selected'), first.id);
    await publish(dual.id);
    const oldChoice = { ...base, scope: 'selected', reviewToken: earlier.token };
    assert.match((await upload(bOnly, oldChoice, 409)).error, /刷新/);
    assert.match((await upload(bOnly, { ...oldChoice, base: dual.id }, 409)).error, /重新检查/);
    const latest = { ...base, base: dual.id },
      current = (await preflight(bOnly, latest)).review.choices.selected;
    assert.match(current.error, /#110.*A.*B.*一起导出/);
    assert.equal(
      (await upload(bOnly, { ...latest, scope: 'selected', reviewToken: current.token }, 409))
        .error,
      current.error
    );
    const sameBoard = pack(['A'], 'A', updated, 'selected'),
      same = await reviewedSave(sameBoard, dual.id);
    await publish(same.id);
    const retry = await reviewedSave(sameBoard, same.id);
    assert.equal(retry.id, same.id);
    assert.equal(retry.duplicate, true);
    const full = await reviewedSave(pack(['B'], 'B', original, 'full'), same.id);
    await publish(full.id);
    await snapshot(first.id, ['10', '11'], '11', original);
    await snapshot(dual.id, ['10', '11'], '10', moved);
    await snapshot(same.id, ['10', '11'], '10', updated);
    await snapshot(full.id, ['11'], '11', original);
    const draft = await upload(pack(['A'], 'A', original, 'selected'), {
      doc: first.doc,
      base: dual.id,
      head: full.id
    });
    const target = { doc: first.doc, base: draft.id, editDraft: '1', revision: 0 };
    const review = (await preflight(sameBoard, target)).review;
    const edited = await upload(sameBoard, {
      ...target,
      scope: review.scope,
      reviewToken: review.choices.selected.token
    });
    assert.equal(edited.id, draft.id);
    await request(`/releases/${draft.id}/confirm`, { revision: 1 });
    await snapshot(draft.id, ['10', '11'], '10', updated);
    await snapshot(dual.id, ['10', '11'], '10', moved);
  });
});
