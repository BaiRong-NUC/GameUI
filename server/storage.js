import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { migrateLibrary } from './infra/migrations/library.js';

export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}
export function text(value, label, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    reject(400, `${label}须为 1–${max} 个字符`);
  return value.trim();
}
export function openStore(directory) {
  const blobs = path.join(directory, 'blobs');
  fs.mkdirSync(blobs, { recursive: true });
  const db = new DatabaseSync(path.join(directory, 'studio.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL,hash TEXT NOT NULL,admin INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER REFERENCES users,expires INTEGER);
    CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members(pid INTEGER REFERENCES projects,uid INTEGER REFERENCES users,role TEXT NOT NULL,PRIMARY KEY(pid,uid));
    CREATE TABLE IF NOT EXISTS invites(token TEXT PRIMARY KEY,pid INTEGER REFERENCES projects,role TEXT NOT NULL,expires INTEGER,used INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS workspace_invites(token TEXT PRIMARY KEY,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS documents(id INTEGER PRIMARY KEY,pid INTEGER REFERENCES projects,name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS retired_maxima(series TEXT PRIMARY KEY,value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS assets(id INTEGER PRIMARY KEY,doc INTEGER REFERENCES documents,kind TEXT,key TEXT,UNIQUE(doc,kind,key));
    CREATE TABLE IF NOT EXISTS versions(id INTEGER PRIMARY KEY,asset INTEGER REFERENCES assets,number INTEGER,hash TEXT NOT NULL,author INTEGER REFERENCES users,created TEXT NOT NULL,note TEXT NOT NULL,UNIQUE(asset,number));
    CREATE TABLE IF NOT EXISTS releases(id INTEGER PRIMARY KEY,doc INTEGER REFERENCES documents,number INTEGER,author INTEGER REFERENCES users,created TEXT NOT NULL,note TEXT NOT NULL,confirmed TEXT,confirmer INTEGER REFERENCES users,items TEXT NOT NULL,UNIQUE(doc,number));`);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  transaction(() => {
    if (
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='draft_comparison_bases'")
        .get()
    )
      return;
    // Keep the original base ID after that release is removed. Only the draft owns this row.
    db.exec(`CREATE TABLE draft_comparison_bases(
        release INTEGER PRIMARY KEY REFERENCES releases ON DELETE CASCADE,
        base INTEGER);
      CREATE TRIGGER remember_draft_base AFTER INSERT ON releases WHEN NEW.confirmed IS NULL BEGIN
        INSERT INTO draft_comparison_bases VALUES(NEW.id, (
          SELECT id FROM releases WHERE doc=NEW.doc AND number<NEW.number AND confirmed IS NOT NULL
          ORDER BY number DESC LIMIT 1));
      END;
      -- A gap since the last confirmation in a pre-upgrade database could have been
      -- a confirmed release. Leave that draft unknown until the client sends its base.
      WITH history AS (
        SELECT id,doc,number,confirmed,row_number() OVER timeline AS position,
          max(CASE WHEN confirmed IS NOT NULL THEN number END) OVER timeline AS baseNumber
        FROM releases WINDOW timeline AS (PARTITION BY doc ORDER BY number)
      )
      INSERT INTO draft_comparison_bases(release,base)
      SELECT d.id,b.id FROM history d LEFT JOIN history b ON b.doc=d.doc AND b.number=d.baseNumber
      WHERE d.confirmed IS NULL AND d.number-coalesce(b.number,0)=d.position-coalesce(b.position,0)`);
  });
  transaction(() => {
    // A stale DELETE must never address a new comment that reused the old maximum id.
    const existing = db
      .prepare("SELECT sql FROM sqlite_schema WHERE name='comments' AND type='table'")
      .get();
    if (existing && /\bAUTOINCREMENT\b/i.test(existing.sql)) return;
    if (existing) db.exec('ALTER TABLE comments RENAME TO comments_before_autoincrement');
    db.exec(
      `CREATE TABLE comments(id INTEGER PRIMARY KEY AUTOINCREMENT,release INTEGER REFERENCES releases,board INTEGER REFERENCES assets,uid INTEGER REFERENCES users,body TEXT,x REAL,y REAL,w REAL,h REAL,created TEXT NOT NULL)`
    );
    if (existing) {
      const columns = 'id,release,board,uid,body,x,y,w,h,created';
      db.exec(`INSERT INTO comments(${columns}) SELECT ${columns} FROM comments_before_autoincrement;
        DROP TABLE comments_before_autoincrement`);
    }
  });
  const statement = (sql) => db.prepare(sql);
  transaction(() => migrateLibrary(db));
  return {
    one: (sql, ...args) => statement(sql).get(...args),
    all: (sql, ...args) => statement(sql).all(...args),
    run: (sql, ...args) => statement(sql).run(...args),
    insert: (sql, ...args) => Number(statement(sql).run(...args).lastInsertRowid),
    transaction,
    // Live maxima cover databases created before version removal was introduced.
    nextNumber(series, liveMax) {
      const retired = statement('SELECT value FROM retired_maxima WHERE series=?').get(series);
      return Math.max(liveMax ?? 0, retired?.value ?? 0) + 1;
    },
    retireNumber(series, value) {
      statement(`INSERT INTO retired_maxima VALUES(?,?) ON CONFLICT(series) DO UPDATE
        SET value=max(value,excluded.value)`).run(series, value);
    },
    blob(hash) {
      if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('无效文件索引');
      return path.join(blobs, hash);
    },
    save(bytes) {
      const hash = digest(bytes),
        target = path.join(blobs, hash);
      if (!fs.existsSync(target)) {
        const temp = path.join(blobs, randomUUID() + '.tmp');
        try {
          fs.writeFileSync(temp, bytes, { flag: 'wx' });
          fs.renameSync(temp, target);
        } finally {
          fs.rmSync(temp, { force: true });
        }
      }
      return hash;
    }
  };
}
