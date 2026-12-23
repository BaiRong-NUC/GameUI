import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync } from 'fflate';
import { scopePackage } from './scope-fixture.js';

export async function checkImportScope({ request, endpoint, files, data }) {
  const dual = scopePackage(files.v1),
    single = scopePackage(files.v2, { single: true });
  const imported = async (bytes, fields = {}, status = 200, role = 'designer') => {
    const form = new FormData();
    form.set('archive', new Blob([bytes]), '交付.zip');
    form.set('note', '范围回归');
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return request(role, endpoint, form, status);
  };
  function inventory() {
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'), { readOnly: true });
    try {
      return ['documents', 'releases', 'assets', 'versions']
        .map((table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n)
        .concat(fs.readdirSync(path.join(data, 'blobs')).sort());
    } finally {
      db.close();
    }
  }
  const first = await imported(dual),
    base = { doc: first.doc, base: first.id };
  await request('designer', `/releases/${first.id}/confirm`, {});
  const row = await request('designer', `/releases/${first.id}`),
    boards = row.items.filter((i) => i.kind === 'board');
  const oldSlices = row.items.filter((i) => i.kind === 'slice' && i.board === boards[1].key);
  const removed = [boards[1], ...oldSlices].map((i) => i.path).sort();
  assert.equal(removed.length, 3);
  const before = inventory();
  await imported(single, base, 428);
  await imported(single, { ...base, scope: 'full' }, 428);
  await imported(single, { ...base, intent: 'review' }, 403, 'developer');
  const { review } = await imported(single, { ...base, intent: 'review' });
  assert.equal(review.number, 1);
  assert.equal(review.scope, null);
  assert.deepEqual(review.choices.selected.removed, []);
  assert.deepEqual(review.choices.full.removed.map((i) => i.path).sort(), removed);
  await imported(
    single,
    { ...base, scope: 'full', reviewToken: review.choices.selected.token },
    409
  );
  const fewer = scopePackage(files.v2, { single: true, omitSlice: true });
  await imported(fewer, { ...base, scope: 'full', reviewToken: review.choices.full.token }, 409);
  const possible = await imported(fewer, { ...base, intent: 'review' });
  assert.equal(possible.review.choices.selected.removed.length, 1);
  assert.equal(possible.review.choices.selected.removed[0].board, boards[0].name);
  assert.deepEqual(inventory(), before);
  const local = await imported(single, {
    ...base,
    scope: 'selected',
    reviewToken: review.choices.selected.token
  });
  const get = (rid) => request('designer', `/releases/${rid}`);
  async function counts(rid) {
    const { items } = await get(rid);
    return [
      items.filter((i) => i.kind === 'board').length,
      items.filter((i) => i.kind === 'slice').length
    ];
  }
  assert.deepEqual(await counts(local.id), [2, 4]);
  await imported(single, { ...base, scope: 'full', reviewToken: review.choices.full.token }, 409);
  await request('designer', `/releases/${local.id}/confirm`, {});
  const current = { doc: first.doc, base: local.id };
  const latest = await imported(single, { ...current, intent: 'review' });
  const full = await imported(single, {
    ...current,
    scope: 'full',
    reviewToken: latest.review.choices.full.token
  });
  assert.deepEqual(await counts(full.id), [1, 2]);
  await request('designer', `/releases/${full.id}/confirm`, {});
  const historical = unzipSync(
    await request('developer', `/releases/${first.id}/slices.zip`, undefined, 200, true)
  );
  assert.equal(Object.keys(historical).length, 4);
  const uploaded = unzipSync(dual);
  for (const s of row.items.filter((i) => i.kind === 'slice'))
    assert.deepEqual(historical[`${s.board}/${s.name}.png`], uploaded['slices/' + s.path]);
  const explicit = await imported(scopePackage(files.v1, { scope: 'full', title: '显式范围.psd' }));
  const declared = scopePackage(files.v2, { scope: 'selected', single: true });
  await request('designer', `/releases/${explicit.id}/confirm`, {});
  const target = { doc: explicit.doc, base: explicit.id };
  await imported(declared, { ...target, scope: 'full' }, 400);
  const direct = await imported(declared, target);
  assert.deepEqual(await counts(direct.id), [2, 4]);
  await request('designer', `/releases/${direct.id}/confirm`, {});
  const last = await imported(scopePackage(files.v2, { scope: 'full', single: true }), {
    ...target,
    base: direct.id
  });
  assert.deepEqual(await counts(last.id), [1, 2]);
  console.log(
    '旧包范围：未选择 428，预检零写入，局部 2 板/4 切图，完整 1 板/2 切图，显式范围及历史四图字节通过'
  );
}
