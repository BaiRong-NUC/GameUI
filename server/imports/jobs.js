import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { digest, reject, text } from '../infra/storage.js';
import { runWorker } from '../infra/run-worker.js';
import { sourceBasis } from './source-reuse.js';
import { stageDelivery } from './upload.js';

export function installImportJobs(app, s, c, access, directory) {
  const spool = path.join(directory, 'import-spool');
  fs.mkdirSync(spool, { recursive: true });
  s.run(`CREATE TABLE IF NOT EXISTS import_jobs(id TEXT PRIMARY KEY,uid INTEGER,pid INTEGER,secret TEXT,
    options TEXT,phase TEXT,name TEXT,updated INTEGER,stage TEXT,result TEXT,error TEXT)`);
  s.run("UPDATE import_jobs SET phase='queued' WHERE phase='parsing'");
  s.run(
    "UPDATE import_jobs SET phase='error',error='传输中断，请重新选择文件',updated=? WHERE phase='uploading'",
    Date.now()
  );
  const retained = new Set(
    s
      .all("SELECT stage FROM import_jobs WHERE phase='queued'")
      .map((r) => path.dirname(JSON.parse(r.stage).file.path))
  );
  for (const entry of fs.readdirSync(spool, { withFileTypes: true })) {
    const dir = path.join(spool, entry.name);
    if (entry.isDirectory() && /^gameui-upload-\w+$/.test(entry.name) && !retained.has(dir))
      fs.rmSync(dir, { recursive: true, force: true });
  }
  const progress = new Map();
  let processing = false;
  async function drain() {
    if (processing) return;
    processing = true;
    try {
      let job;
      while (
        (job = s.one(
          "SELECT * FROM import_jobs WHERE phase='queued' ORDER BY updated,rowid LIMIT 1"
        ))
      ) {
        const { body, file } = JSON.parse(job.stage);
        s.run("UPDATE import_jobs SET phase='parsing' WHERE id=?", job.id);
        progress.set(job.id, 1);
        try {
          await runWorker(
            new URL('./job-worker.js', import.meta.url),
            { directory, uid: job.uid, pid: job.pid, jobId: job.id, body, file },
            (p) => progress.set(job.id, p)
          );
        } catch (err) {
          s.run(
            "UPDATE import_jobs SET phase='error',error=?,updated=? WHERE id=? AND phase<>'done'",
            err.message,
            Date.now(),
            job.id
          );
        } finally {
          progress.delete(job.id);
          await fs.promises.rm(path.dirname(file.path), {
            recursive: true,
            force: true,
            maxRetries: 3
          });
          s.run('UPDATE import_jobs SET stage=NULL WHERE id=?', job.id);
        }
      }
    } finally {
      processing = false;
    }
  }
  const schedule = () => void drain().catch(console.error);
  schedule();
  app.post('/api/projects/:pid/import/jobs', (req, res) => {
    const pid = Number(req.params.pid);
    access(req, pid, 'upload');
    const options = { format: 'image', note: text(req.body.note, '版本说明', 1000) };
    for (const key of ['doc', 'base', 'head', 'revision', 'editDraft', 'groupId', 'groupName'])
      if (req.body[key] != null) options[key] = String(req.body[key]);
    if (options.doc && c.document(req, options.doc, 'upload').doc.pid !== pid)
      reject(404, '目标文件不在当前项目');
    const id = randomUUID(),
      token = randomBytes(32).toString('hex');
    s.run(
      "DELETE FROM import_jobs WHERE updated<? AND phase IN ('waiting','error','done')",
      Date.now() - 86400000
    );
    s.run(
      "INSERT INTO import_jobs(id,uid,pid,secret,options,phase,name,updated) VALUES(?,?,?,?,?,'waiting',?,?)",
      id,
      req.user.id,
      pid,
      digest(token),
      JSON.stringify(options),
      String(req.body.name || ''),
      Date.now()
    );
    res.json({ id, token });
  });
  app.get('/api/import-jobs', (req, res) => {
    const rows = s.all(
      `SELECT id,pid,phase,name,updated,result,error FROM import_jobs WHERE uid=? AND
      ((phase IN ('waiting','error') AND updated>?) OR phase IN ('uploading','queued','parsing') OR (phase='done' AND updated>?)) ORDER BY updated`,
      req.user.id,
      Date.now() - 3600000,
      Date.now() - 15000
    );
    res.json(
      rows
        .filter((r) => {
          try {
            access(req, r.pid, 'upload');
            return true;
          } catch {
            return false;
          }
        })
        .map((r) => ({
          ...r,
          result: JSON.parse(r.result),
          progress: r.phase === 'done' ? 100 : (progress.get(r.id) ?? 0)
        }))
    );
  });

  // A one-time ticket authorizes this specific import only, without exporting a browser session.
  app.post('/transfer/:id/:step', async (req, res) => {
    const job = s.one(
      'SELECT * FROM import_jobs WHERE id=? AND secret=?',
      req.params.id,
      digest(req.get('X-Upload-Ticket') || '')
    );
    if (!job || job.phase !== 'waiting' || job.updated < Date.now() - 3600000)
      reject(409, '上传任务已失效，请重新发起');
    req.user = s.one('SELECT id,admin FROM users WHERE id=? AND removed=0', job.uid);
    if (!req.user) reject(403, '账号已移除');
    req.params.pid = job.pid;
    access(req, job.pid, 'upload');
    const options = JSON.parse(job.options);
    if (req.params.step === 'cancel') {
      s.run('DELETE FROM import_jobs WHERE id=?', job.id);
      return res.json({});
    }
    if (req.params.step === 'basis') {
      const name = text(req.body.name, '文件名', 255);
      s.run('UPDATE import_jobs SET name=?,updated=? WHERE id=?', name, Date.now(), job.id);
      req.body = { name, base: options.base };
      return res.json(sourceBasis(s, c, req));
    }
    if (req.params.step !== 'upload') reject(404, '未知上传操作');
    s.run(
      "UPDATE import_jobs SET phase='uploading',secret=NULL,updated=? WHERE id=?",
      Date.now(),
      job.id
    );
    const length = Number(req.get('content-length'));
    let received = 0,
      stage;
    req.on('data', (chunk) => {
      received += chunk.length;
      if (length) progress.set(job.id, Math.min(99, Math.floor((received / length) * 100)));
    });
    // Install multer's consumers before the request stream can start flowing.
    req.pause();
    try {
      stage = await stageDelivery(req, res, spool);
      const file = req.files?.source?.[0];
      if (!file || req.files.archive) reject(400, '请选择独立设计稿');
      if (req.body.nativeName) {
        if (typeof req.body.nativeName !== 'string' || /[\\/\u0000]/.test(req.body.nativeName))
          reject(400, '文件名称无效');
        file.originalname = req.body.nativeName;
      }
      const body = { ...options };
      for (const key of ['ranges', 'sourceSize', 'reuseRelease', 'reuseHash'])
        if (req.body[key] !== undefined) body[key] = req.body[key];
      s.run(
        "UPDATE import_jobs SET phase='queued',name=?,stage=?,updated=? WHERE id=?",
        file.originalname,
        JSON.stringify({ body, file }),
        Date.now(),
        job.id
      );
    } catch (err) {
      if (stage) await fs.promises.rm(stage, { recursive: true, force: true, maxRetries: 3 });
      s.run(
        "UPDATE import_jobs SET phase='error',error=?,updated=? WHERE id=?",
        err.message,
        Date.now(),
        job.id
      );
      throw err;
    } finally {
      progress.delete(job.id);
    }
    res.status(202).json({ job: job.id });
    schedule();
  });
}
