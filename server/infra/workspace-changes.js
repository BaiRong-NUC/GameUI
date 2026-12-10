import { randomUUID } from 'node:crypto';
import { digest } from './storage.js';

// Triggers also see commits from import workers. Rolled-back writes never wake clients.
export function installWorkspaceChanges(app, store) {
  store.run(`CREATE TABLE IF NOT EXISTS workspace_revisions (
    topic TEXT, owner INTEGER, revision INTEGER NOT NULL, PRIMARY KEY(topic,owner))`);
  const topics = [
    ['projects', 'catalog', 'SELECT entry.id'],
    ['members', 'catalog', 'SELECT entry.pid'],
    ['invites', 'catalog', 'SELECT entry.pid'],
    ['project_leads', 'catalog', 'SELECT entry.pid'],
    ['users', 'catalog', 'SELECT pid FROM members WHERE uid=entry.id'],
    ['users', 'directory', 'SELECT 0'],
    ['document_groups', 'content', 'SELECT entry.pid'],
    ['documents', 'content', 'SELECT entry.pid'],
    ['releases', 'content', 'SELECT pid FROM documents WHERE id=entry.doc'],
    ['canvas_board_metadata', 'content', 'SELECT pid FROM documents WHERE id=entry.doc'],
    [
      'canvas_board_groups',
      'content',
      'SELECT d.pid FROM canvas_board_metadata m JOIN documents d ON d.id=m.doc WHERE m.asset=entry.asset'
    ],
    [
      'board_positions',
      'content',
      'SELECT d.pid FROM assets a JOIN documents d ON d.id=a.doc WHERE a.id=entry.asset'
    ],
    ['comments', 'comments', 'SELECT entry.release'],
    ['import_jobs', 'jobs', 'SELECT entry.uid'],
    ['design_recipients', 'inbox', 'SELECT entry.uid'],
    ['name_requests', 'requests', 'SELECT 0']
  ];
  store.transaction(() => {
    for (const [table, topic, owners] of topics) {
      for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
        const select = owners.replaceAll('entry.', action === 'DELETE' ? 'OLD.' : 'NEW.');
        store.run(`CREATE TRIGGER IF NOT EXISTS sync_${table}_${topic}_${action} AFTER ${action} ON ${table}
          BEGIN INSERT INTO workspace_revisions WITH owners(owner) AS (${select})
          SELECT '${topic}',owner,1 FROM owners WHERE owner IS NOT NULL
          ON CONFLICT(topic,owner) DO UPDATE SET revision=revision+1; END`);
      }
    }
  });
  const epoch = randomUUID();
  const revision = (topic, id) =>
    store.one('SELECT revision FROM workspace_revisions WHERE topic=? AND owner=?', topic, id)
      ?.revision ?? 0;
  function snapshot(req) {
    const account = store.one(
      `SELECT u.id,u.name,u.admin FROM sessions s JOIN users u ON u.id=s.uid WHERE s.token=? AND s.expires>? AND u.removed=0`,
      req.token,
      Date.now()
    );
    if (!account) return null;
    const rows = store.all(
      `SELECT p.id,coalesce(r.revision,0) AS catalog,coalesce(c.revision,0) AS content FROM projects p
      LEFT JOIN workspace_revisions r ON r.topic='catalog' AND r.owner=p.id
      LEFT JOIN workspace_revisions c ON c.topic='content' AND c.owner=p.id
      WHERE ? OR p.id IN (SELECT pid FROM members WHERE uid=?) ORDER BY p.id`,
      account.admin,
      account.id
    );
    const pid = Number(req.query.project),
      rid = Number(req.query.release);
    const project = rows.find((r) => r.id === pid);
    const result = {
      catalog: digest(JSON.stringify([epoch, account, rows.map((r) => [r.id, r.catalog])])),
      content:
        project?.content ??
        (!pid && !req.get('Authorization')
          ? digest(JSON.stringify(rows.map((r) => [r.id, r.content])))
          : 0)
    };
    if (!req.get('Authorization')) {
      result.comments =
        project &&
        rid &&
        store.one(
          `SELECT r.id FROM releases r JOIN documents d ON d.id=r.doc WHERE r.id=? AND d.pid=?
        AND (r.confirmed IS NOT NULL OR ? OR EXISTS (SELECT 1 FROM members WHERE pid=d.pid AND uid=? AND role IN ('owner','designer')) OR EXISTS (SELECT 1 FROM project_leads WHERE pid=d.pid AND uid=?))`,
          rid,
          pid,
          account.admin,
          account.id,
          account.id
        )
          ? revision('comments', rid)
          : 0;
      result.jobs = revision('jobs', account.id);
      result.inbox = `${revision('inbox', account.id)}.${account.admin ? revision('requests', 0) : 0}`;
      result.directory = account.admin ? revision('directory', 0) : 0;
    }
    return { ...result, cursor: digest(JSON.stringify(result)) };
  }
  const pending = new Set();
  let closing = false;
  let previousWrites;
  // One cheap SQLite check per tick for all connected clients, including other DB connections.
  const clock = setInterval(() => {
    if (!pending.size) return;
    const writes = JSON.stringify(
      store.one(
        'SELECT total_changes() AS local, data_version AS external FROM pragma_data_version'
      )
    );
    const changed = writes !== previousWrites;
    previousWrites = writes;
    for (const check of pending) check(changed);
  }, 350);
  clock.unref();
  app.get('/api/changes', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const deadline = Date.now() + 24000;
    function check(changed) {
      if (closing) {
        pending.delete(check);
        return res.sendStatus(503);
      }
      if (!changed && Date.now() < deadline) return;
      try {
        const data = snapshot(req);
        if (data && data.cursor === req.query.since && Date.now() < deadline) return;
        pending.delete(check);
        if (!data) return res.status(401).json({ error: '登录已过期，请重新登录' });
        res.json(data);
      } catch (error) {
        pending.delete(check);
        next(error);
      }
    }
    pending.add(check);
    res.once('close', () => pending.delete(check));
    check(true);
  });
  return () => {
    closing = true;
    clearInterval(clock);
    for (const check of pending) check(true);
  };
}
