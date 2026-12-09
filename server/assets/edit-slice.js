import { canvasPng } from './canvas.js';
import { reject } from '../infra/storage.js';
import { checkRevision, itemFor } from '../releases/catalog.js';
import { saveDraft } from '../imports/edit-draft.js';
import { collect } from '../releases/release-removal.js';
import { recordStorageWrites } from '../releases/storage-usage.js';

export function installSliceEditor(app, s, c) {
  function editable(req) {
    const row = c.release(req, req.params.id, 'upload');
    c.checkBase(row.doc, row.id);
    checkRevision(row, req.body?.revision);
    if (typeof req.body?.confirmed !== 'boolean' || req.body.confirmed !== !!row.confirmed)
      reject(409, '交付状态已变化，请刷新后重试');
    if (row.confirmed) c.requireNoDraft(row.doc);
    else if (row.author !== req.user.id && c.document(req, row.doc).role !== 'owner')
      reject(403, '只有草稿作者或管理员可以编辑');
    return row;
  }
  app.post('/api/releases/:id/assets/:aid/visibility', (req, res) => {
    const hidden = req.body?.hidden;
    if (typeof hidden !== 'boolean') reject(400, '请选择素材库展示状态');
    res.json(
      s.transaction(() => {
        const row = editable(req);
        const item = itemFor(row, req.params.aid);
        if (item.kind !== 'slice') reject(400, '请选择独立切图');
        if ((item.libraryHidden ?? !!item.hidden) === hidden)
          return { doc: row.doc, id: row.id, number: row.number };
        item.libraryHidden = hidden;
        const prior = c.latest(row.doc);
        return row.confirmed
          ? c.draft(
              row.doc,
              prior,
              row.items,
              req.user.id,
              `${hidden ? '隐藏' : '展示'}素材「${item.name}」`
            )
          : saveDraft(s, prior, row.note, row.items);
      })
    );
  });
  app.post('/api/releases/:id/assets/:aid/canvas', async (req, res) => {
    const { width, height, center } = req.body ?? {};
    const base = editable(req);
    const item = itemFor(base, req.params.aid);
    const standalone =
      item.kind === 'board' &&
      item.key === 'image' &&
      !item.layers?.length &&
      /\.(png|jpe?g|webp)$/i.test(item.name) &&
      !base.items.some((asset) => asset.kind === 'slice');
    if (item.kind !== 'slice' && !standalone) reject(400, '请选择独立切图');
    if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0))
      reject(400, '宽高须为正整数');
    if (
      !center ||
      ![center.x, center.y].every(Number.isFinite) ||
      center.x < 0 ||
      center.x > width ||
      center.y < 0 ||
      center.y > height
    )
      reject(400, '中心点须位于切图画布内');

    const dx = Math.trunc((width - item.width) / 2),
      dy = Math.trunc((height - item.height) / 2);
    const png = await canvasPng(c.file(item), item, width, height);
    const result = s.transaction(() => {
      const current = editable(req);
      const prior = c.latest(current.doc);
      const edited = standalone
        ? { kind: 'slice', board: item.key, key: 'image', name: item.name, path: 'image.png' }
        : itemFor(current, item.id);
      if (!png && edited.center?.x === center.x && edited.center?.y === center.y)
        return { doc: current.doc, id: current.id, number: current.number, sliceId: item.id };
      const writes = new Map();
      const note = `编辑切图「${item.name}」`;
      const hash = png ? s.save(png, writes) : c.hash(item);
      Object.assign(
        edited,
        c.version(current.doc, 'slice', edited.key, hash, req.user.id, note, true),
        {
          x: item.x - dx,
          y: item.y - dy,
          width,
          height,
          webCanvas: !!(item.webCanvas || width !== item.width || height !== item.height),
          customCenter: true,
          center: { x: center.x, y: center.y }
        }
      );
      if (standalone) current.items.push(edited);
      const saved = current.confirmed
        ? c.draft(current.doc, prior, current.items, req.user.id, note)
        : saveDraft(s, prior, current.note, current.items);
      recordStorageWrites(s, saved.id, writes, !current.confirmed);
      return { ...saved, sliceId: edited.id };
    });
    collect(s);
    res.json(result);
  });
}
