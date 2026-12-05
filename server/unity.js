import fs from 'node:fs';
import sharp from 'sharp';
import { Zip, ZipPassThrough, strToU8 } from 'fflate';
import { boardFrom } from './packs.js';
import { capabilities } from './auth.js';

// Legacy Unity handoff: direct Canvas children, top-left anchors and pixel coordinates.
function element(item, id, kind) {
  return {
    ...item,
    id,
    sprite: `slices/${kind}_${id}.png`,
    spriteKind: kind,
    rectTransform: {
      anchorMin: { x: 0, y: 1 },
      anchorMax: { x: 0, y: 1 },
      pivot: { x: 0, y: 1 },
      anchoredPosition: { x: item.x, y: -item.y },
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
    const row = c.release(req, req.params.rid, 'slice'),
      board = boardFrom(row, req.params.bid),
      { role } = c.document(req, row.doc);
    const original = capabilities[role].includes('source'),
      boardFile = c.file(board);
    const design = original ? 'design.png' : 'preview.webp';
    const reference = original
      ? boardFile
      : await sharp(boardFile)
          .resize({ width: 1680, height: 1680, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 86 })
          .toBuffer();
    const image = await sharp(reference).metadata();
    const slices = row.items.filter((i) => i.kind === 'slice' && i.board === board.key);
    const elements = slices.map((i) => element(i, i.id, 'independent'));
    const lastSliceId = slices.reduce((last, slice) => Math.max(last, slice.id), 0);
    const crops = board.layers.map((l, index) =>
      element(l, lastSliceId + index + 1, original ? 'composite-crop' : 'preview-crop')
    );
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
      coordinateSystem: 'top-left pixels; Unity top-left anchor and pivot',
      elements: [...elements, ...crops],
      assets: assets.map(({ hash, ...info }) => info)
    };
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
        'Canvas 使用 manifest.canvas 的参考分辨率。元素是画板直接子级，锚点与轴心为左上角 (0,1)，位置 (x,-y)。independent 为独立切图，composite-crop 与 preview-crop 分别从合成图和授权预览裁出。普通切图包在 assets 中，缺少布局坐标。字体与材质需在 Unity 内映射。'
      )
    );
    if (original) await stream(design, boardFile);
    else write(design, reference);
    for (const [index, item] of slices.entries()) {
      if (res.destroyed) return;
      await stream(elements[index].sprite, c.file(item));
    }
    for (const item of crops) {
      if (res.destroyed) return;
      write(
        item.sprite,
        await sharp(reference)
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
