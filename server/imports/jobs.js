import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { digest, reject, text } from '../infra/storage.js';
import { runWorker } from '../infra/run-worker.js';
import { pipeline } from 'node:stream/promises';
import { receiveUpload, stageDelivery } from './upload.js';
import { pluginImageHashes } from './plugin-delta.js';
import { checkPluginDestination } from '../documents/groups.js';
import { checkBoardTarget, readBoardIdentity } from './board-identity.js';
import { uploadRate } from '../../public/shared/upload-rate.js';

export function installImportJobs(app, s, c, access, directory) {
  const spool = path.join(directory, 'import-spool');
  fs.mkdirSync(spool, { recursive: true });
  s.run(`CREATE TABLE IF NOT EXISTS import_jobs(id TEXT PRIMARY KEY,uid INTEGER,pid INTEGER,secret TEXT,
    options TEXT,phase TEXT,name TEXT,updated INTEGER,stage TEXT,result TEXT,error TEXT)`);
  if (!s.all('PRAGMA table_info(import_jobs)').some((column) => column.name === 'error_dismissed'))
    s.run('ALTER TABLE import_jobs ADD COLUMN error_dismissed INTEGER NOT NULL DEFAULT 0');
  s.run("UPDATE import_jobs SET phase='queued' WHERE phase='parsing'");
  s.run(
    "UPDATE import_jobs SET phase='error',error='传输中断，请重新选择文件',updated=? WHERE phase='uploading'",
    Date.now()
  );
  function stageDirectory(stage) {
    const { file } = JSON.parse(stage);
    return path.dirname(file.path);
  }
  function expireReviews() {
    for (const job of s.all(
      "SELECT id,stage FROM import_jobs WHERE phase='review' AND updated<?",
      Date.now() - 86400000
    )) {
      s.run(
        "UPDATE import_jobs SET phase='error',stage=NULL,error='核对已过期，请重新上传',updated=? WHERE id=?",
        Date.now(),
        job.id
      );
      fs.rmSync(stageDirectory(job.stage), { recursive: true, force: true });
    }
  }
  expireReviews();
  const cleanup = setInterval(expireReviews, 3600000);
  cleanup.unref();
  const retained = new Set(
    s
      .all("SELECT stage FROM import_jobs WHERE phase IN ('queued','review')")
      .map((r) => stageDirectory(r.stage))
  );
  for (const entry of fs.readdirSync(spool, { withFileTypes: true })) {
    const dir = path.join(spool, entry.name);
    if (entry.isDirectory() && /^gameui-upload-\w+$/.test(entry.name) && !retained.has(dir))
      fs.rmSync(dir, { recursive: true, force: true });
  }
  const progress = new Map();
  const rates = new Map();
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
        const stage = JSON.parse(job.stage);
        s.run("UPDATE import_jobs SET phase='parsing' WHERE id=?", job.id);
        progress.set(job.id, 1);
        try {
          const result = await runWorker(
            new URL('./job-worker.js', import.meta.url),
            { directory, uid: job.uid, pid: job.pid, jobId: job.id, ...stage },
            (p) => progress.set(job.id, p)
          );
          if (result.review)
            s.run(
              "UPDATE import_jobs SET phase='review',result=?,updated=? WHERE id=?",
              JSON.stringify(result),
              Date.now(),
              job.id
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
          if (s.one('SELECT phase FROM import_jobs WHERE id=?', job.id)?.phase !== 'review') {
            await fs.promises.rm(path.dirname(stage.file.path), {
              recursive: true,
              force: true,
              maxRetries: 3
            });
            s.run('UPDATE import_jobs SET stage=NULL WHERE id=?', job.id);
          }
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
    const format = req.body.format ?? 'image';
    if (!['image', 'package', 'plugin'].includes(format)) reject(400, '导入方式无效');
    const options = { format };
    if (req.body.note) options.note = text(req.body.note, '版本说明', 1000);
    for (const key of ['doc', 'base', 'head', 'revision', 'editDraft', 'groupId', 'groupName'])
      if (req.body[key] != null) options[key] = String(req.body[key]);
    const doc = options.doc && c.document(req, options.doc, 'upload').doc;
    if (doc && doc.pid !== pid) reject(404, '目标文件不在当前项目');
    if (format === 'plugin') {
      if (req.body.documentName !== undefined)
        options.documentName = text(req.body.documentName, '设计文件名称');
      const identity = readBoardIdentity(req.body);
      if (identity) {
        options.documentName = text(req.body.documentName, '画板名称');
        Object.assign(options, identity, {
          targetBoard: req.body.targetBoard,
          newBoard: req.body.newBoard === true
        });
      }
      checkPluginDestination(s, pid, options, req.user.id, doc);
      if (identity) checkBoardTarget(s, pid, options, req.user.id, doc);
    }
    const reuse =
      format === 'plugin' && req.body.reuseImages && doc
        ? pluginImageHashes(c, req, options)
        : undefined;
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
    res.json({ id, token, reuse });
  });
  app.get('/api/import-jobs', (req, res) => {
    const rows = s.all(
      `SELECT id,pid,phase,name,updated,result,error FROM import_jobs WHERE uid=?
      AND (?=0 OR json_extract(options,'$.format')='plugin') AND
      ((phase='error' AND error_dismissed=0 AND updated>?) OR phase IN ('uploading','queued','parsing','review') OR (phase='done' AND updated>?)) ORDER BY updated`,
      req.user.id,
      Number(!!req.get('Authorization')),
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
          ...(r.phase === 'uploading' && { bytesPerSecond: rates.get(r.id)?.() }),
          progress: r.phase === 'done' ? 100 : (progress.get(r.id) ?? 0)
        }))
    );
  });

  app.post('/api/import-jobs/:id/dismiss-error', (req, res) => {
    // A client can observe a disconnected upload before the server records its failure.
    s.run(
      'UPDATE import_jobs SET error_dismissed=1 WHERE id=? AND uid=?',
      req.params.id,
      req.user.id
    );
    res.json({});
  });

  app.post('/api/import-jobs/:id/review', (req, res) => {
    const job = s.one(
      "SELECT * FROM import_jobs WHERE id=? AND uid=? AND phase='review'",
      req.params.id,
      req.user.id
    );
    if (!job) reject(409, '此任务已处理，请刷新');
    access(req, job.pid, 'upload');
    const stage = JSON.parse(job.stage);
    if (req.body.cancel === true) {
      s.run('DELETE FROM import_jobs WHERE id=?', job.id);
      fs.rmSync(path.dirname(stage.file.path), { recursive: true, force: true });
    } else {
      const { scope, token } = req.body;
      const choice = JSON.parse(job.result).review.choices[scope];
      if (!choice || choice.error || !token || token !== choice.token)
        reject(400, '请选择有效的更新范围');
      delete stage.body.intent;
      Object.assign(stage.body, { scope, reviewToken: token });
      s.run(
        "UPDATE import_jobs SET phase='queued',stage=?,result=NULL,updated=? WHERE id=?",
        JSON.stringify(stage),
        Date.now(),
        job.id
      );
      schedule();
    }
    res.json({});
  });
  // Only a job issued by a signed-in uploader can accept a package from Photoshop.
  app.post('/transfer/:id/upload', async (req, res) => {
    const job = s.one(
      'SELECT * FROM import_jobs WHERE id=? AND secret=?',
      req.params.id,
      digest(req.get('X-Upload-Ticket') || '')
    );
    if (!job || job.phase !== 'waiting' || job.updated < Date.now() - 3600000)
      reject(409, '投递已失效，请从工作台重新发起');
    const options = JSON.parse(job.options);
    const plugin = options.format === 'plugin';
    const delta = plugin && req.is('application/vnd.gameui.zip-delta');
    if (plugin && !delta && !req.is('application/zip')) reject(400, '请选择插件交付包');
    req.user = s.one('SELECT id,admin FROM users WHERE id=? AND removed=0', job.uid);
    if (!req.user) reject(403, '账号已移除');
    access(req, job.pid, 'upload');
    s.run(
      "UPDATE import_jobs SET phase='uploading',secret=NULL,updated=? WHERE id=?",
      Date.now(),
      job.id
    );
    const length = Number(req.get('content-length'));
    const rate = uploadRate();
    rates.set(job.id, rate);
    let received = 0,
      stage;
    req.on('data', (chunk) => {
      received += chunk.length;
      rate(received);
      if (length) progress.set(job.id, Math.min(99, Math.floor((received / length) * 100)));
    });
    // Install multer's consumers before the request stream can start flowing.
    req.pause();
    try {
      let file, source;
      const body = { ...options };
      if (plugin) {
        if (delta) body.pluginDelta = true;
        stage = await fs.promises.mkdtemp(path.join(spool, 'gameui-upload-'));
        const target = path.join(stage, 'delivery.zip');
        await receiveUpload(req, res, () =>
          pipeline(req, fs.createWriteStream(target, { flags: 'wx' }))
        );
        file = {
          path: target,
          originalname: 'Photoshop 交付.zip',
          size: (await fs.promises.stat(target)).size
        };
      } else {
        stage = await stageDelivery(req, res, spool);
        source = req.files?.source?.[0];
        const archive = req.files?.archive?.[0];
        file = body.format === 'image' ? source : archive;
        if (!file || (body.format === 'image' && archive)) reject(400, '文件与导入方式不符');
        if (body.format === 'image') {
          source = undefined;
          for (const key of ['ranges', 'sourceSize', 'reuseRelease', 'reuseHash'])
            if (req.body[key] !== undefined) body[key] = req.body[key];
        } else if (Number(body.base)) body.intent = 'review';
      }
      s.run(
        "UPDATE import_jobs SET phase='queued',name=?,stage=?,updated=? WHERE id=?",
        file.originalname,
        JSON.stringify({
          body,
          file,
          source,
          reviewKey: body.intent ? randomBytes(32).toString('hex') : undefined
        }),
        Date.now(),
        job.id
      );
    } catch (err) {
      s.run(
        "UPDATE import_jobs SET phase='error',error=?,updated=? WHERE id=?",
        err.message,
        Date.now(),
        job.id
      );
      if (stage) await fs.promises.rm(stage, { recursive: true, force: true, maxRetries: 3 });
      if (res.writableEnded || res.destroyed) return;
      throw err;
    } finally {
      rates.delete(job.id);
      progress.delete(job.id);
    }
    res.status(202).json({ job: job.id });
    schedule();
  });
}
