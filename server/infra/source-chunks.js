import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';

import { chunks, max } from '../../public/shared/source-chunks.js';

// Keep the incomplete last block across reads so old files get identical boundaries.
function* fileChunks(fd, size) {
  const window = Buffer.allocUnsafe(max * 8);
  let used = 0,
    position = 0;
  while (position < size) {
    const read = fs.readSync(
      fd,
      window,
      used,
      Math.min(window.length - used, size - position),
      position
    );
    if (!read) throw Error('历史源稿读取不完整');
    used += read;
    position += read;
    let consumed = 0;
    for (const block of chunks(window.subarray(0, used))) {
      if (position < size && consumed + block.length === used) break;
      yield block;
      consumed += block.length;
    }
    window.copy(window, 0, consumed, used);
    used -= consumed;
  }
}

const ordered = `SELECT p.offset,c.bytes FROM source_parts p JOIN source_chunks c ON c.hash=p.chunk
  WHERE p.source=? AND p.offset BETWEEN ? AND ? ORDER BY p.offset`;

export function sourceChunks(db, databaseFile, store, digest) {
  db.exec(`CREATE TABLE IF NOT EXISTS source_manifests(hash TEXT PRIMARY KEY, size INTEGER NOT NULL, extension TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS source_chunks(hash TEXT PRIMARY KEY, bytes BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS source_parts(source TEXT NOT NULL REFERENCES source_manifests ON DELETE CASCADE,
      offset INTEGER NOT NULL, chunk TEXT NOT NULL REFERENCES source_chunks, PRIMARY KEY(source,offset)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS source_parts_chunk ON source_parts(chunk);
    CREATE TRIGGER IF NOT EXISTS retire_source_chunk AFTER DELETE ON source_parts BEGIN
      DELETE FROM source_chunks WHERE hash=OLD.chunk AND NOT EXISTS(SELECT 1 FROM source_parts WHERE chunk=OLD.chunk);
    END;`);
  const find = db.prepare('SELECT * FROM source_manifests WHERE hash=?');
  const known = db.prepare('SELECT 1 FROM source_chunks WHERE hash=?');
  const insert = db.prepare('INSERT INTO source_chunks VALUES(?,?)');
  const part = db.prepare('INSERT INTO source_parts VALUES(?,?,?)');
  function index(hash, size, header, blocks, writes) {
    store.run(
      'INSERT INTO source_manifests VALUES(?,?,?)',
      hash,
      size,
      header.readUInt16BE(4) === 1 ? '.psd' : '.psb'
    );
    let offset = 0;
    for (const block of blocks) {
      const key = createHash('sha256').update(block).digest('hex');
      if (!known.get(key)) {
        insert.run(key, block);
        writes?.set('chunk:' + key, block.length);
      }
      part.run(hash, offset, key);
      offset += block.length;
    }
  }
  function indexPrevious(version) {
    if (!version) return;
    const { hash } = store.one('SELECT hash FROM versions WHERE id=?', version);
    if (find.get(hash)) return;
    const fd = fs.openSync(store.blob(hash), 'r');
    try {
      const header = Buffer.alloc(6);
      if (fs.readSync(fd, header, 0, 6, 0) !== 6 || header.toString('ascii', 0, 4) !== '8BPS')
        return;
      const size = fs.fstatSync(fd).size;
      const checksum = createHash('sha256');
      function* verified() {
        for (const block of fileChunks(fd, size)) {
          checksum.update(block);
          yield block;
        }
        if (checksum.digest('hex') !== hash) throw Error('历史源稿校验失败');
      }
      index(hash, size, header, verified());
      store.run('INSERT OR IGNORE INTO pending_blob_removals VALUES(?)', hash);
    } finally {
      fs.closeSync(fd);
    }
  }
  return {
    info: (hash) => find.get(hash),
    save(bytes, previousVersion, writes, verifiedHash) {
      if (bytes.toString('ascii', 0, 4) !== '8BPS') return store.save(bytes, writes);
      indexPrevious(previousVersion);
      const hash = verifiedHash ?? digest(bytes);
      if (!find.get(hash)) {
        index(hash, bytes.length, bytes, chunks(bytes), writes);
        if (fs.existsSync(store.blob(hash)))
          store.run('INSERT OR IGNORE INTO pending_blob_removals VALUES(?)', hash);
      }
      return hash;
    },
    parts(hash) {
      return store.all(
        'SELECT offset,chunk FROM source_parts WHERE source=? ORDER BY offset',
        hash
      );
    },
    copyRange(hash, offset, length, target, dest) {
      const first = db
        .prepare('SELECT max(offset) AS offset FROM source_parts WHERE source=? AND offset<=?')
        .get(hash, offset).offset;
      const end = offset + length;
      let copied = 0;
      for (const part of db.prepare(ordered).iterate(hash, first, end - 1)) {
        const bytes = part.bytes.subarray(Math.max(0, offset - part.offset), end - part.offset);
        target.set(bytes, dest + copied);
        copied += bytes.length;
      }
      if (copied !== length) throw Error('源稿索引不完整');
    },
    read(hash, shared = false) {
      const info = find.get(hash);
      if (!info) return fs.readFileSync(store.blob(hash));
      const data = shared
        ? Buffer.from(new SharedArrayBuffer(info.size))
        : Buffer.allocUnsafe(info.size);
      let written = 0;
      for (const { offset, bytes } of db.prepare(ordered).iterate(hash, 0, info.size)) {
        if (offset !== written) throw Error('源稿索引不完整');
        data.set(bytes, offset);
        written += bytes.length;
      }
      if (written !== info.size) throw Error('源稿长度不一致');
      return data;
    },
    stream(hash, start, end) {
      // Each download pins its own read snapshot while writers can remove old versions.
      const reader = new DatabaseSync(databaseFile, { readOnly: true });
      try {
        reader.exec('BEGIN');
        const first = reader
          .prepare('SELECT max(offset) AS offset FROM source_parts WHERE source=? AND offset<=?')
          .get(hash, start).offset;
        if (first === null) throw Error('源稿内容不存在');
        function* bytes() {
          let next = first;
          for (const row of reader.prepare(ordered).iterate(hash, first, end)) {
            if (row.offset !== next) throw Error('源稿索引不完整');
            next += row.bytes.length;
            yield row.bytes.subarray(Math.max(0, start - row.offset), end - row.offset + 1);
          }
          if (next <= end) throw Error('源稿长度不一致');
        }
        const stream = Readable.from(bytes(), { objectMode: false });
        stream.once('close', () => reader.close());
        return stream;
      } catch (error) {
        reader.close();
        throw error;
      }
    }
  };
}
