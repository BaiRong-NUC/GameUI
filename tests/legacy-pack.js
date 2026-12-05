import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { digest } from '../server/infra/storage.js';

// Populate an isolated test database with a release from the former pack uploader.
export async function legacyPack(directory, baseId, images) {
  const files = [];
  for (const [name, bytes] of Object.entries(images)) {
    const { width, height } = await sharp(bytes).metadata();
    const hash = digest(bytes);
    fs.writeFileSync(path.join(directory, 'blobs', hash), bytes);
    files.push({ name, width, height, hash });
  }
  const db = new DatabaseSync(path.join(directory, 'studio.sqlite'));
  try {
    db.exec('BEGIN IMMEDIATE');
    const base = db.prepare('SELECT * FROM releases WHERE id=?').get(baseId);
    const json = JSON.stringify(files);
    const pack = db
      .prepare('INSERT INTO board_packs(fingerprint,files) VALUES(?,?)')
      .run(digest(json), json);
    const items = JSON.parse(base.items);
    items.find((item) => item.kind === 'board').packs = [
      { id: Number(pack.lastInsertRowid), name: '配套切图', count: files.length }
    ];
    const number = base.number + 1;
    const result = db
      .prepare(
        'INSERT INTO releases(doc,number,parentNumber,author,created,note,items) VALUES(?,?,?,?,?,?,?)'
      )
      .run(
        base.doc,
        number,
        base.number,
        base.author,
        base.created,
        '历史切图包',
        JSON.stringify(items)
      );
    db.exec('COMMIT');
    return { id: Number(result.lastInsertRowid), doc: base.doc, number };
  } finally {
    db.close();
  }
}
