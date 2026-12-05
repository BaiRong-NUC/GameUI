import { checkRevision, differences } from './catalog.js';
import { reject, text } from '../infra/storage.js';

export function installReleases(app, s, c) {
  const previousConfirmed = (row) =>
    s.one(
      'SELECT id,number,items FROM releases WHERE doc=? AND number<? AND confirmed IS NOT NULL ORDER BY number DESC LIMIT 1',
      row.doc,
      row.number
    );
  app.get('/api/releases/:id', (req, res) => {
    const row = c.release(req, req.params.id);
    const prior = previousConfirmed(row);
    res.json({
      ...row,
      comparisonBase: prior ? { id: prior.id, number: prior.number } : null,
      summary: differences(prior ? JSON.parse(prior.items) : [], row.items)
    });
  });
  app.post('/api/releases/:id/fork', (req, res) => {
    const draft = s.transaction(() => {
      const source = c.release(req, req.params.id, 'upload');
      checkRevision(source, req.body?.revision);
      const head = c.checkBase(source.doc, req.body?.head);
      return c.draft(
        source.doc,
        head,
        source.items,
        req.user.id,
        text(req.body.note, '版本说明', 1000),
        source.number
      );
    });
    res.status(201).json(draft);
  });
  app.post('/api/releases/:id/confirm', (req, res) => {
    s.transaction(() => {
      const row = c.release(req, req.params.id, 'confirm');
      if (row.confirmed) return;
      checkRevision(row, req.body?.revision);
      if (c.latest(row.doc).id !== row.id) reject(409, '请确认最新草稿');
      const expected =
        req.body?.comparisonBase === undefined
          ? s.one('SELECT base FROM draft_comparison_bases WHERE release=?', row.id)?.base
          : req.body.comparisonBase;
      if (expected !== (previousConfirmed(row)?.id ?? null))
        reject(409, '比较底本已变化，请刷新页面并重新核对后确认交付');
      s.run(
        'UPDATE releases SET confirmed=?,confirmer=? WHERE id=?',
        new Date().toISOString(),
        req.user.id,
        row.id
      );
      s.run('DELETE FROM draft_comparison_bases WHERE release=?', row.id);
    });
    res.json({ ok: true });
  });
}
