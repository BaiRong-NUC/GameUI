import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export async function checkSourcePath({ artist, root, row, bytes, data, name }) {
  const source = row.items.find((i) => i.kind === 'source');
  const endpoint = `/documents/${row.doc}/assets/${source.id}`;
  const revisions = async () =>
    (await artist(root + '/documents')).find((d) => d.id === row.doc).releases.map((r) => r.id);
  const before = await revisions();
  function rename(target, status = 200) {
    const fields = new FormData();
    fields.set('base', row.id);
    fields.set('path', target);
    fields.set('note', '调整源稿交付路径');
    return artist(endpoint, fields, status);
  }
  const error = await rename('仅改路径/错误.png', 400);
  assert.match(error.error, /交付路径的扩展名/);
  assert.deepEqual(await revisions(), before);
  const suffix = path.extname(name);
  if (suffix === '.psb') {
    // Reproduce an already-saved legacy path in this test's isolated database.
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      const items = JSON.parse(
        db.prepare('SELECT items FROM releases WHERE id=?').get(row.id).items
      );
      items.find((i) => i.id === source.id).path = '旧记录.png';
      db.prepare('UPDATE releases SET items=? WHERE id=?').run(JSON.stringify(items), row.id);
    } finally {
      db.close();
    }
    await rename('仍然错误.png', 400);
  }
  const original = await artist(
    `/releases/${row.id}/assets/${source.id}/file`,
    undefined,
    200,
    'response'
  );
  assert.ok(original.headers.get('content-disposition').toLowerCase().includes(suffix));
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes);
  const alias = suffix === '.jpeg' ? '.JPG' : suffix.toUpperCase();
  const target = '新版面/主设计' + alias;
  const next = await rename(target);
  const item = (await artist('/releases/' + next.id)).items.find((i) => i.id === source.id);
  assert.equal(item.path, target);
  assert.equal(item.version, source.version);
  const download = await artist(
    `/releases/${next.id}/assets/${source.id}/file`,
    undefined,
    200,
    'response'
  );
  assert.ok(download.headers.get('content-disposition').includes(alias));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
}
