import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export async function checkSourcePath({ artist, row, bytes, data, name }) {
  const source = row.items.find((i) => i.kind === 'source');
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
  }
  const original = await artist(
    `/releases/${row.id}/assets/${source.id}/file`,
    undefined,
    200,
    'response'
  );
  assert.ok(original.headers.get('content-disposition').toLowerCase().includes(suffix));
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes);
}
