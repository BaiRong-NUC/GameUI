import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { runWorker } from '../server/infra/run-worker.js';
import { openImage } from '../server/infra/image.js';
import { digest } from '../server/infra/storage.js';

const appearance = [
  'opacity',
  'fillOpacity',
  'vectorFill',
  'vectorStroke',
  'cornerRadii',
  'globalAngle',
  'styleDetails',
  'tracking',
  'leading',
  'autoLeading',
  'verticalAlignment'
];

function match(left, right, label) {
  if (!isDeepStrictEqual(left, right)) throw Error(`源稿与历史交付不符（${label}）`);
}

// Accept newly measured properties. Every previously recorded value must agree.
function styleChanges(before, after, label) {
  const common = { ...after },
    patch = {};
  for (const key of appearance) {
    if (!Object.hasOwn(before, key) && Object.hasOwn(after, key)) {
      patch[key] = after[key];
      delete common[key];
    }
  }
  if (before.type === 'adjustment' && after.type === 'shape' && after.vectorFill) {
    patch.type = after.type;
    common.type = before.type;
  }
  if (!isDeepStrictEqual(before.textStyles, after.textStyles)) {
    match(before.textStyles?.length, after.textStyles?.length, label);
    before.textStyles.forEach((run, index) => styleChanges(run, after.textStyles[index], label));
    patch.textStyles = after.textStyles;
    common.textStyles = before.textStyles;
  }
  match(before, common, label);
  return patch;
}

async function sameImage(before, after, label) {
  if (!before || !after) throw Error(`需要完整画板和切图（${label}）`);
  if (Buffer.from(before).equals(after)) return;
  const pixels = async (data) =>
    digest(await openImage(data).toColourspace('srgb').ensureAlpha().raw().toBuffer());
  match(await pixels(before), await pixels(after), label);
}

const parse = (archive) =>
  runWorker(new URL('../server/imports/delivery-worker.js', import.meta.url), { archive });
const jsonFields = (fields) => JSON.parse(JSON.stringify(fields));

async function prepare(db, directory, release, file) {
  const snapshot = db.prepare('SELECT items FROM releases WHERE id=?').get(release)?.items;
  if (!snapshot) throw Error(`找不到交付记录 ${release}`);
  const items = JSON.parse(snapshot),
    archive = items.find((item) => item.kind === 'archive');
  if (!archive?.documentId) throw Error('需要包含原始 Photoshop 插件包的交付');
  const hashOf = (item) =>
    db.prepare('SELECT hash FROM versions WHERE id=? AND asset=?').get(item.version, item.id)?.hash;
  const originalHash = hashOf(archive);
  const original = await fs.readFile(path.join(directory, 'blobs', originalHash));
  match(digest(original), originalHash, '原始 ZIP');
  const exported = await fs.readFile(file),
    exportHash = digest(exported);
  const old = await parse(original),
    fresh = await parse(exported);
  match(
    [old.documentId, old.document, old.scope, old.designScale],
    [fresh.documentId, fresh.document, fresh.scope, fresh.designScale],
    '文档、范围及倍率'
  );
  match(old.documentId, archive.documentId, '文档标识');
  match(
    old.artboards.map((b) => b.id),
    fresh.artboards.map((b) => b.id),
    '画板集合'
  );
  const boards = [];
  for (const [index, oldBoard] of old.artboards.entries()) {
    const { layers, texts, slices, preview, ...frame } = oldBoard;
    const {
      layers: newLayers,
      texts: newTexts,
      slices: newSlices,
      preview: newPreview,
      ...newFrame
    } = fresh.artboards[index];
    const board = items.find((item) => item.kind === 'board' && item.key === frame.id);
    if (!board?.layers || !preview) throw Error(`交付缺少完整画板（${frame.name}）`);
    match(frame, newFrame, frame.name);
    match(
      [board.width, board.height, hashOf(board)],
      [frame.width, frame.height, digest(preview)],
      frame.name
    );
    await sameImage(preview, newPreview, frame.name);
    match(slices.length, newSlices.length, '切图数量');
    for (const [i, slice] of slices.entries()) {
      const { bytes, sha256, ...info } = slice;
      const { bytes: next, sha256: nextHash, ...newInfo } = newSlices[i];
      styleChanges(info, newInfo, slice.name);
      if (sha256 !== nextHash) await sameImage(bytes, next, slice.name);
    }
    const previous = [...layers, ...texts],
      updated = [...newLayers, ...newTexts];
    const published = new Map(board.layers.map((layer) => [layer.layerId, layer]));
    match(previous.length, updated.length, '图层数量');
    match(previous.length, published.size, '已入库图层数量');
    const styles = [];
    for (const [i, layer] of previous.entries()) {
      const stored = published.get(layer.layerId);
      if (!stored) throw Error(`交付中缺少图层 ${layer.layerId}`);
      const source = jsonFields(layer);
      for (const [key, value] of Object.entries(source))
        match(stored[key], value, `${layer.name} · ${key}`);
      const patch = styleChanges(source, jsonFields(updated[i]), layer.name);
      for (const [key, value] of Object.entries(patch)) {
        if (!Object.hasOwn(source, key) && Object.hasOwn(stored, key))
          match(stored[key], value, `${layer.name} · ${key}`);
      }
      if (Object.keys(patch).length) styles.push({ layerId: layer.layerId, ...patch });
    }
    if (styles.length)
      boards.push({
        version: board.version,
        layerDigest: digest(JSON.stringify(board.layers)),
        styles
      });
  }
  return { release, snapshot, exportHash, boards };
}

export async function restoreInspection(directory, pairs, apply = false) {
  const db = new DatabaseSync(await fs.realpath(path.join(directory, 'studio.sqlite')), {
    readOnly: !apply
  });
  try {
    const plans = [];
    for (const [release, file] of pairs) plans.push(await prepare(db, directory, release, file));
    if (apply) {
      db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
      try {
        const put = db.prepare(
          'INSERT INTO board_inspection_styles(version,layerDigest,exportHash,styles) VALUES(?,?,?,?) ON CONFLICT(version,layerDigest) DO NOTHING'
        );
        const saved = db.prepare(
          'SELECT styles FROM board_inspection_styles WHERE version=? AND layerDigest=?'
        );
        for (const { release, snapshot, exportHash, boards } of plans) {
          match(
            db.prepare('SELECT items FROM releases WHERE id=?').get(release)?.items,
            snapshot,
            '交付验证后已更新'
          );
          for (const { version, layerDigest, styles } of boards) {
            put.run(version, layerDigest, exportHash, JSON.stringify(styles));
            match(JSON.parse(saved.get(version, layerDigest).styles), styles, '已有的样式补录');
          }
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return plans.map(({ release, boards }) => ({
      release,
      boards: boards.length,
      layers: boards.reduce((n, b) => n + b.styles.length, 0)
    }));
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const [directory, ...args] = process.argv.slice(2);
  const apply = args.at(-1) === '--apply';
  if (apply) args.pop();
  if (!directory || !args.length || args.length % 2)
    throw Error(
      '用法：node tool/restore-inspection.mjs 数据目录 交付ID 同范围重导.zip [交付ID 重导.zip ...] [--apply]'
    );
  const pairs = [];
  for (let i = 0; i < args.length; i += 2) pairs.push([Number(args[i]), args[i + 1]]);
  console.log(
    JSON.stringify({ applied: apply, releases: await restoreInspection(directory, pairs, apply) })
  );
}
