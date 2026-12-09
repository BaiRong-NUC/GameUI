import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { storageOverview } from './storage-usage.js';

const { directory } = workerData;
const db = new DatabaseSync(path.join(directory, 'studio.sqlite'), { readOnly: true });
try {
  db.exec('BEGIN');
  const store = {
    all: (sql, ...args) => db.prepare(sql).all(...args),
    blob: (hash) => path.join(directory, 'blobs', hash)
  };
  parentPort.postMessage(storageOverview(store, directory));
} finally {
  db.close();
}
