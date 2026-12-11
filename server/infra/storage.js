import { upgrade } from './migrations/upgrade.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  migrateLibrary,
  migrateDesignCreators,
  migrateNestedGroups,
  migrateCreatorNumbers
} from './migrations/library.js';
import { sourceChunks } from './source-chunks.js';

export function digest(bytes) {
  const hash = createHash('sha256');
  if (typeof bytes === 'string') hash.update(bytes);
  else {
    const block = 16 * 1024 * 1024;
    for (let i = 0; i < bytes.length; i += block) hash.update(bytes.subarray(i, i + block));
  }
  return hash.digest('hex');
}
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
  const databaseFile = path.join(directory, 'studio.sqlite');
  const db = new DatabaseSync(databaseFile);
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
    CREATE TABLE IF NOT EXISTS board_inspection_styles(
      version INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,layerDigest TEXT NOT NULL,
      exportHash TEXT NOT NULL,styles TEXT NOT NULL,PRIMARY KEY(version,layerDigest));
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
  upgrade(db, transaction);
  db.exec(`CREATE TABLE IF NOT EXISTS photoshop_board_links (
    doc INTEGER NOT NULL REFERENCES documents ON DELETE CASCADE, boardKey TEXT NOT NULL,
    sourceId TEXT NOT NULL, layerKey TEXT NOT NULL, PRIMARY KEY(doc,boardKey), UNIQUE(doc,sourceId,layerKey));
    CREATE TABLE IF NOT EXISTS photoshop_board_renames (
    release INTEGER PRIMARY KEY REFERENCES releases ON DELETE CASCADE, boardKey TEXT NOT NULL,
    beforeName TEXT NOT NULL, afterName TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS board_upload_activity (
    uid INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,asset INTEGER NOT NULL REFERENCES assets ON DELETE CASCADE,
    uploadedAt TEXT NOT NULL, PRIMARY KEY(uid,asset));`);
  const statement = (sql) => db.prepare(sql);
  transaction(() => {
    migrateLibrary(db);
    migrateDesignCreators(db);
    migrateNestedGroups(db);
    migrateCreatorNumbers(db);
  });
  const store = {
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
    save(bytes, writes) {
      const hash = digest(bytes),
        target = path.join(blobs, hash);
      if (!fs.existsSync(target)) {
        const temp = path.join(blobs, randomUUID() + '.tmp');
        try {
          fs.writeFileSync(temp, bytes, { flag: 'wx' });
          fs.renameSync(temp, target);
          writes?.set('blob:' + hash, bytes.length);
        } finally {
          fs.rmSync(temp, { force: true });
        }
      }
      return hash;
    }
  };
  store.sources = sourceChunks(db, databaseFile, store, digest);
  return store;
}
