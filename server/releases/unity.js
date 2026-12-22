import fs from 'node:fs';
import { imagePreview, openImage } from '../infra/image.js';
import { Zip, ZipPassThrough, strToU8 } from 'fflate';
import { deliverySlices } from '../../public/shared/delivery-slices.js';
import { capabilities } from '../identity/auth.js';
import { boardFrom } from './packs.js';
import { fillLegacyBoardFrames } from './partial-boards.js';
import { reject } from '../infra/storage.js';

// Board rectangles and slice centers use top-left pixels. Unity measures from the Canvas center, Y up.
function element(board, item, id, kind) {
  const center = item.center ?? { x: item.width / 2, y: item.height / 2 };
  return {
    ...item,
    id,
    sprite: `slices/${kind}_${id}.png`,
    spriteKind: kind,
    rectTransform: {
      anchorMin: { x: 0.5, y: 0.5 },
      anchorMax: { x: 0.5, y: 0.5 },
      pivot: { x: center.x / item.width, y: 1 - center.y / item.height },
      anchoredPosition: {
        x: item.x + center.x - board.width / 2,
        y: board.height / 2 - (item.y + center.y)
      },
      sizeDelta: { x: item.width, y: item.height }
    }
  };
}
function crop(rect, board, image) {
  const sx = image.width / board.width,
    sy = image.height / board.height;
  const left = Math.min(image.width - 1, Math.max(0, Math.floor(rect.x * sx))),
    top = Math.min(image.height - 1, Math.max(0, Math.floor(rect.y * sy)));
  return {
    left,
    top,
    width: Math.max(1, Math.min(image.width, Math.ceil((rect.x + rect.width) * sx)) - left),
    height: Math.max(1, Math.min(image.height, Math.ceil((rect.y + rect.height) * sy)) - top)
  };
}
export function installUnity(app, s, c) {
  app.get('/api/releases/:rid/boards/:bid/unity.zip', async (req, res) => {
    const { row, role } = c.readRelease(req, req.params.rid, 'slice');
    const board = boardFrom(row, req.params.bid);
    const canDownloadSource = capabilities[role].includes('source');
    // A board may also store independent PNGs that are only for layer inspection.
    if (!canDownloadSource) await fillLegacyBoardFrames(s, row.items);
    const items = canDownloadSource ? row.items : deliverySlices(row.items);
    const boardSlices = items.filter(
      (i) => i.kind === 'slice' && i.board === board.key && (canDownloadSource || !i.hidden)
    );
    const shownIds = new Set(req.query.show === undefined ? [] : String(req.query.show).split(','));
    const shown = boardSlices.filter((i) => shownIds.has(String(i.id)));
    if (shown.length !== shownIds.size) reject(400, '请选择当前画板中的切图');
    const boardFile = c.file(board);
    const design = canDownloadSource ? 'design.png' : 'preview.webp';
    const reference = canDownloadSource ? boardFile : await imagePreview(boardFile);
    const cropKind = canDownloadSource ? 'composite-crop' : 'preview-crop';
    const image = await openImage(reference).metadata();
    const shownKeys = new Set(shown.map((i) => i.key));
    const slices = boardSlices.filter((i) => !i.hidden || shownIds.has(String(i.id)));
    const lastSliceId = slices.reduce((last, slice) => Math.max(last, slice.id), 0);
    const unmatchedSlices = new Map(slices.map((slice) => [slice.key, slice]));
    for (const layer of board.layers ?? []) {
      if (layer.coveredBySlice && layer.sliceKey && !shownKeys.has(layer.sliceKey))
        unmatchedSlices.delete(layer.sliceKey);
    }
    const layers = (board.layers ?? [])
      .filter(
        (layer) =>
          ((!layer.hidden && !layer.coveredBySlice) ||
            shownKeys.has(layer.sliceKey ?? String(layer.layerId))) &&
          !layer.helper &&
          (layer.type !== 'group' || unmatchedSlices.has(layer.sliceKey)) &&
          ((layer.width > 0 && layer.height > 0) || unmatchedSlices.has(layer.sliceKey)) &&
          layer.type !== 'adjustment'
      )
      .map((layer, index) => {
        // A slice key is the PS layer ID. The slice's database ID identifies its PNG.
        const key =
          layer.sliceKey ??
          (Number.isSafeInteger(layer.layerId) && layer.layerId > 0
            ? String(layer.layerId)
            : undefined);
        const slice = key === undefined ? undefined : unmatchedSlices.get(key);
        if (slice) {
          unmatchedSlices.delete(slice.key);
          // Keep the layer's slot and metadata, but use the PNG's (possibly padded) rectangle.
          return element(board, { ...layer, ...slice, hidden: false }, slice.id, 'independent');
        }
        return element(board, layer, lastSliceId + index + 1, cropKind);
      });
    const standalone = slices
      .filter((s) => unmatchedSlices.has(s.key))
      .map((s) => element(board, { ...s, hidden: false }, s.id, 'independent'));
    const assets = [];
    for (const pack of board.packs ?? []) {
      const files = JSON.parse(s.one('SELECT files FROM board_packs WHERE id=?', pack.id).files);
      for (const file of files)
        assets.push({ ...file, pack: pack.name, path: `assets/${pack.id}/${file.name}` });
    }
    const manifest = {
      schemaVersion: 1,
      releaseId: row.id,
      versionId: board.version,
      canvas: { width: board.width, height: board.height },
      design,
      coordinateSystem:
        'Top-left pixel bounds. Unity anchors at canvas center, Y up, pivots centered by default.',
      elements: [...standalone, ...layers],
      assets: assets.map(({ hash, ...info }) => info)
    };
    // Styles that depend on neighbouring layers cannot be reproduced by simply
    // stacking normal Unity Images. Supply the saved composition as a PNG sprite.
    if (
      board.layers?.some(
        (l) => !l.hidden && (l.styleDetails || l.sliceWarning || l.blendMode || l.adjustment)
      )
    ) {
      manifest.compositeSprite = canDownloadSource ? design : 'appearance.png';
    }
    res.attachment(`unity-V${row.number}-board-${board.id}.zip`);
    const archive = new Zip((error, data, last) => {
      if (error) return res.destroy(error);
      res.write(data);
      if (last) res.end();
    });
    function write(name, bytes) {
      const entry = new ZipPassThrough(name);
      archive.add(entry);
      entry.push(bytes, true);
    }
    async function stream(name, file) {
      const entry = new ZipPassThrough(name);
      archive.add(entry);
      for await (const chunk of fs.createReadStream(file)) {
        if (res.destroyed) return;
        entry.push(chunk);
      }
      entry.push(new Uint8Array(), true);
    }
    write('manifest.json', strToU8(JSON.stringify(manifest, null, 2)));
    write(
      'README.txt',
      strToU8(
        'Canvas 使用 manifest.canvas 的参考分辨率。按 elements[].rectTransform 创建画板的直接子节点。\n' +
          'anchorMin 和 anchorMax 均为 (0.5, 0.5)。pivot 默认为 (0.5, 0.5)，自定义切图中心点会作为轴心。\n' +
          'anchoredPosition 是轴心相对画板中心的偏移，X 向右、Y 向上。sizeDelta 为元素宽高。\n' +
          'independent 为独立切图，composite-crop 从画板合成图裁出，preview-crop 从画板预览图裁出。普通切图包在 assets 中，缺少布局坐标。字体与材质需在 Unity 内映射。' +
          (manifest.compositeSprite
            ? `\n要显示含特殊效果的整张画板，将 ${manifest.compositeSprite} 设为单个 Image 的 Sprite，并设为画板尺寸。`
            : '')
      )
    );
    if (canDownloadSource) await stream(design, boardFile);
    else write(design, reference);
    if (manifest.compositeSprite === 'appearance.png')
      write('appearance.png', await openImage(reference).png().toBuffer());
    for (const item of manifest.elements) {
      if (res.destroyed) return;
      if (item.spriteKind === 'independent') await stream(item.sprite, c.file(item));
      else
        write(
          item.sprite,
          await openImage(reference)
            .extract(crop(item, board, image))
            .png()
            .toBuffer()
        );
    }
    for (const item of assets) {
      if (res.destroyed) return;
      await stream(item.path, s.blob(item.hash));
    }
    archive.end();
  });
}
