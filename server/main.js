import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runWorker } from './infra/run-worker.js';
import { openStore } from './infra/storage.js';
import { installAuth } from './identity/auth.js';
import { catalog } from './releases/catalog.js';
import { installUnity } from './releases/unity.js';
import { installPacks } from './releases/packs.js';
import { installImports } from './imports/imports.js';
import { installImportJobs } from './imports/jobs.js';
import { installUpdateInbox } from './projects/update-inbox.js';
import { installBoardNotifications } from './projects/board-notifications.js';
import { installReleases } from './releases/releases.js';
import { installReleaseRemoval } from './releases/release-removal.js';
import { installProjectRemoval } from './projects/project-removal.js';
import { installAssetDownloads } from './assets/downloads.js';
import { installSliceEditor } from './assets/edit-slice.js';
import { installDocumentGroups } from './documents/groups.js';
import { installDocumentList } from './documents/list.js';
import { installCanvasUndo } from './documents/canvas-undo.js';
import { installCanvasBoardCopies } from './documents/canvas-board-copies.js';
import { installComments } from './comments/comments.js';
import { legacyPublicPaths } from './infra/legacy-public.js';
import { installWorkspaceChanges } from './infra/workspace-changes.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = path.resolve(process.env.GAMEUI_DATA || path.join(root, 'data'));
const host = process.env.GAMEUI_HOST || '127.0.0.1',
  port = Number(process.env.GAMEUI_PORT ?? 3211);
const app = express(),
  store = openStore(directory);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
  );
  next();
});
app.use(express.json({ limit: '80kb' }));
const access = installAuth(app, store),
  repository = catalog(store, access);
installDocumentGroups(app, store, access);
installDocumentList(app, store, repository, access);
installCanvasBoardCopies(app, store, repository, access);
installImports(app, store, repository, access);
installImportJobs(app, store, repository, access, directory);
installUpdateInbox(app, store, access);
installBoardNotifications(app, store, repository);
installReleases(app, store, repository);
installAssetDownloads(app, store, repository);
installSliceEditor(app, store, repository);
installComments(app, store, repository);
installPacks(app, store, repository);
installReleaseRemoval(app, store, repository);
const closeCanvasUndo = installCanvasUndo(app, store, access);
installProjectRemoval(app, store);
installUnity(app, store, repository);
const closeChanges = installWorkspaceChanges(app, store);
let storageRequest;
app.get('/api/admin/storage', async (req, res) => {
  storageRequest ??= runWorker(new URL('./releases/storage-worker.js', import.meta.url), {
    directory
  }).finally(() => {
    storageRequest = undefined;
  });
  res.set('Cache-Control', 'no-store').json(await storageRequest);
});
app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));
app.use(legacyPublicPaths);
app.use(express.static(path.join(root, 'public'), { index: 'index.html' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status || (error.name === 'MulterError' ? 400 : 500);
  if (status >= 500) console.error(error);
  res.status(status).json({ error: status < 500 ? error.message : '服务端处理失败' });
});
const basePath = process.env.GAMEUI_BASE_PATH || '';
if (basePath && !/^\/[A-Za-z0-9_-]+$/.test(basePath)) throw Error('Invalid GAMEUI_BASE_PATH');
const listener = basePath ? express() : app;
if (basePath) {
  listener.disable('x-powered-by');
  listener.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method) || req.path !== basePath) return next();
    const query = req.originalUrl.indexOf('?');
    res.set('Cache-Control', 'no-store');
    return res.redirect(307, `${basePath}/${query < 0 ? '' : req.originalUrl.slice(query)}`);
  });
  listener.use(basePath, app);
  listener.use((req, res) => res.sendStatus(404));
}
const server = listener.listen(port, host, () => {
  const boundPort = server.address().port;
  console.log(`GameUI Studio http://${host}:${boundPort}${basePath}/\n数据目录 ${directory}`);
  if (process.env.GAMEUI_READY_FILE)
    fs.writeFileSync(process.env.GAMEUI_READY_FILE, `${boundPort}\n`);
});
server.requestTimeout = 0;
function shutdown() {
  closeCanvasUndo();
  closeChanges();
  server.close();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
server.on('error', (error) => {
  console.error(
    error.code === 'EADDRINUSE'
      ? `端口 ${port} 已占用，请修改 GAMEUI_PORT 或打开已有实例。`
      : error.message
  );
  process.exit(1);
});
