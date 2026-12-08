import sharp from 'sharp';
import { reject } from '../infra/storage.js';
import { checkRevision, itemFor } from '../releases/catalog.js';
import { saveDraft } from '../imports/edit-draft.js';
import { collect } from '../releases/release-removal.js';
import { recordStorageWrites } from '../releases/storage-usage.js';

export function installSliceEditor(app, s, c) {
  app.post('/api/releases/:id/assets/:aid/canvas', async (req, res) => {
    const { width, height, center, revision } = req.body ?? {};
    function editable() {
      const row = c.release(req, req.params.id, 'upload');
      c.checkBase(row.doc, row.id);
      checkRevision(row, revision);
      if (typeof req.body?.confirmed !== 'boolean' || req.body.confirmed !== !!row.confirmed)
        reject(409, '交付状态已变化，请刷新后重试');
      if (row.confirmed) c.requireNoDraft(row.doc);
      else if (row.author !== req.user.id && c.document(req, row.doc).role !== 'owner')
        reject(403, '只有草稿作者或管理员可以编辑');
      return row;
    }
    const base = editable();
    const item = itemFor(base, req.params.aid);
    const standalone =
      item.kind === 'board' &&
      item.key === 'image' &&
      !item.layers?.length &&
      /\.(png|jpe?g|webp)$/i.test(item.name) &&
      !base.items.some((asset) => asset.kind === 'slice');
    if (item.kind !== 'slice' && !standalone) reject(400, '请选择独立切图');
    if (
      ![width, height].every((n) => Number.isSafeInteger(n) && n > 0) ||
      width * height > 40000000
    )
      reject(400, '宽高须为正整数，画布最多 4000 万像素');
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
    let png;
    if (width !== item.width || height !== item.height) {
      let pipeline = sharp(c.file(item)).ensureAlpha();
      if (width < item.width || height < item.height)
        pipeline = pipeline.extract({
          left: Math.max(0, -dx),
          top: Math.max(0, -dy),
          width: Math.min(width, item.width),
          height: Math.min(height, item.height)
        });
      if (width > item.width || height > item.height)
        pipeline = pipeline.extend({
          left: Math.max(0, dx),
          right: Math.max(0, width - item.width - dx),
          top: Math.max(0, dy),
          bottom: Math.max(0, height - item.height - dy),
          background: { r: 0, g: 0, b: 0, alpha: 0 }
        });
      png = await pipeline.png().toBuffer();
    }
    const result = s.transaction(() => {
      const current = editable();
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
