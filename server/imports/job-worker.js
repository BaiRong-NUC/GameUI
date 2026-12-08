import { parentPort, workerData } from 'node:worker_threads';
import { openStore, reject } from '../infra/storage.js';
import { projectAccess } from '../identity/auth.js';
import { catalog } from '../releases/catalog.js';
import { createImporter } from './imports.js';
import { readUpload } from './upload.js';

try {
  const { directory, uid, pid, body, file, jobId } = workerData;
  const s = openStore(directory);
  const access = projectAccess(s);
  const req = { params: { pid }, body, files: { source: [file] }, jobId };
  // Re-read the account when the importer checks permissions before committing.
  Object.defineProperty(req, 'user', {
    get() {
      return (
        s.one('SELECT id,admin FROM users WHERE id=? AND removed=0', uid) ??
        reject(403, '账号已移除')
      );
    }
  });
  access(req, pid, 'upload');
  file.buffer = await readUpload(file);
  const result = await createImporter(
    s,
    catalog(s, access),
    access
  )(req, (progress) => parentPort.postMessage({ progress }));
  parentPort.postMessage(result);
} catch (err) {
  parentPort.postMessage({
    error: err.status ? err.message : '后台导入失败',
    status: err.status || 500
  });
  if (!err.status) console.error(err);
}
