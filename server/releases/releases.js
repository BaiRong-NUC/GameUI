import { checkRevision, differences } from './catalog.js';
import { reject, text } from '../infra/storage.js';
import { capabilities } from '../identity/auth.js';
import { documentStorage } from './storage-usage.js';
import { fillLegacyBoardFrames } from './partial-boards.js';
import { inspectionStyles } from './inspection-styles.js';

export function installReleases(app, s, c) {
  s.transaction(() => {
    if (!s.all('PRAGMA table_info(releases)').some((column) => column.name === 'displayName'))
      s.run('ALTER TABLE releases ADD COLUMN displayName TEXT');
  });
  s.run(`CREATE TABLE IF NOT EXISTS release_storage(release INTEGER PRIMARY KEY REFERENCES releases ON DELETE CASCADE,
    addedBytes INTEGER NOT NULL, draftWrites TEXT)`);
  app.get('/api/documents/:did/storage', (req, res) => {
    const usage = s.transaction(() => {
      const { doc, role } = c.document(req, req.params.did, 'preview');
      return documentStorage(s, doc.id, capabilities[role].includes('upload'));
    });
    res.json(usage);
  });
  const previousConfirmed = (row) =>
    s.one(
      'SELECT id,number,items FROM releases WHERE doc=? AND number<? AND confirmed IS NOT NULL ORDER BY number DESC LIMIT 1',
      row.doc,
      row.number
    );
  app.get('/api/releases/:id', async (req, res) => {
    const row = c.release(req, req.params.id);
    const prior = previousConfirmed(row);
    const summary = differences(prior ? JSON.parse(prior.items) : [], row.items);
    await fillLegacyBoardFrames(s, row.items);
    res.json({
      ...row,
      inspectionStyles: inspectionStyles(s, row.items),
      comparisonBase: prior ? { id: prior.id, number: prior.number } : null,
      summary
    });
  });
  app.patch('/api/releases/:id', (req, res) => {
    const displayName = s.transaction(() => {
      const { row } = c.managedRelease(req, req.params.id, '重命名');
      const name = text(req.body?.displayName, '版本名称');
      if ((req.body.previous ?? null) !== row.displayName)
        reject(409, '版本名称已变更，请刷新后重试');
      if (row.displayName !== name)
        s.run('UPDATE releases SET displayName=? WHERE id=?', name, row.id);
      return name;
    });
    res.json({ displayName });
  });
  app.post('/api/releases/:id/confirm', (req, res) => {
    s.transaction(() => {
      const row = c.release(req, req.params.id, 'confirm');
      if (row.confirmed) return;
      checkRevision(row, req.body?.revision);
      if (c.pendingDraft(row.doc)?.id !== row.id) reject(409, '请确认最新草稿');
      const expected =
        req.body?.comparisonBase === undefined
          ? s.one('SELECT base FROM draft_comparison_bases WHERE release=?', row.id)?.base
          : req.body.comparisonBase;
      if (expected !== (previousConfirmed(row)?.id ?? null))
        reject(409, '比较底本已变化，请刷新页面并重新核对后确认交付');
      s.run(
        'UPDATE releases SET note=?,confirmed=?,confirmer=? WHERE id=?',
        text(req.body?.note ?? row.note, '版本说明', 1000),
        new Date().toISOString(),
        req.user.id,
        row.id
      );
      s.run('DELETE FROM draft_comparison_bases WHERE release=?', row.id);
      s.run('UPDATE release_storage SET draftWrites=NULL WHERE release=?', row.id);
    });
    res.json({ ok: true });
  });
}
