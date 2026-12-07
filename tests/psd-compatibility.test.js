import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { writePsdBuffer } from 'ag-psd';
import { runWorker } from '../server/infra/run-worker.js';

function row(values, alpha = []) {
  return {
    width: values.length,
    height: 1,
    data: Uint8ClampedArray.from(values.flatMap((v, i) => [v, v, v, alpha[i] ?? 255]))
  };
}

async function importPsd(children) {
  const source = writePsdBuffer({
    width: 4,
    height: 1,
    imageData: row([10, 20, 30, 40]),
    children
  });
  return runWorker(new URL('../server/imports/standalone-worker.js', import.meta.url), {
    name: '验收.psd',
    source
  });
}

async function pixels(board, id) {
  const slice = board.slices.find((s) => s.layerId === id);
  assert.ok(slice, `缺少切图 ${id}`);
  const bytes = await sharp(Buffer.from(slice.bytes)).raw().toBuffer();
  return Array.from({ length: 4 }, (_, x) => {
    const p = (-slice.y * 4 + x) * 4;
    return [bytes[p], bytes[p + 3]];
  });
}

test('直传 PSD：剪贴层链、组内调整和混合保留基底透明度', async () => {
  const base = { id: 1, name: '-h-底图', imageData: row([100, 100, 100, 100], [0, 128, 255, 255]) };
  const clips = [
    {
      id: 2,
      name: '-h-纹理',
      clipping: true,
      blendMode: 'multiply',
      imageData: row([128, 128, 128, 128])
    },
    { id: 3, name: '反相', clipping: true, adjustment: { type: 'invert' } }
  ];
  const {
    artboards: [board],
    warnings
  } = await importPsd([base, ...clips]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(await pixels(board, 1), [
    [0, 0],
    [205, 128],
    [205, 255],
    [205, 255]
  ]);
  const single = await pixels(board, 2);
  assert.deepEqual(
    single.map((p) => p[1]),
    [0, 128, 255, 255]
  );
  assert.equal(board.layers.find((l) => l.layerId === 2).clipBaseId, 1);
  assert.equal(board.layers.find((l) => l.layerId === 3).adjustment, 'invert');
  const grouped = await importPsd([
    {
      id: 6,
      name: '-h-组',
      children: [{ id: 8, name: '底色', imageData: row([20, 20, 20, 20]) }, base, ...clips]
    }
  ]);
  assert.deepEqual(await pixels(grouped.artboards[0], 6), [
    [20, 255],
    [113, 255],
    [205, 255],
    [205, 255]
  ]);
});

test('直传 PSD：识别矢量蒙版、隐藏和空图层，复杂调整保留原稿预览及其他切图', async () => {
  const knots = [
    [1, 0],
    [3, 0],
    [3, 1],
    [1, 1]
  ].map(([x, y]) => ({ linked: true, points: [x, y, x, y, x, y] }));
  const {
    artboards: [board],
    warnings
  } = await importPsd([
    {
      id: 10,
      name: '-h-图标',
      imageData: row([100, 100, 100, 100]),
      vectorMask: { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots }] }
    },
    {
      id: 11,
      name: '-h-调色组',
      children: [
        { id: 12, name: '背景', imageData: row([50, 50, 50, 50]) },
        { id: 13, name: '自然饱和度', adjustment: { type: 'vibrance', vibrance: 15 } }
      ]
    },
    { id: 14, name: '隐藏组', hidden: true, children: [{ id: 15, name: '空层' }] }
  ]);
  assert.deepEqual(
    (await pixels(board, 10)).map((p) => p[1]),
    [0, 255, 255, 0]
  );
  assert.deepEqual(
    board.layers.map((l) => l.layerId),
    [10, 11, 12, 13, 14, 15]
  );
  assert.equal(board.layers[1].type, 'group');
  assert.equal(board.layers[5].hidden, true);
  assert.equal(board.layers[5].parentId, 14);
  assert.match(board.layers[1].sliceWarning, /vibrance/);
  assert.equal(warnings.length, 1);
  assert.deepEqual(
    [...(await sharp(Buffer.from(board.preview)).removeAlpha().raw().toBuffer())].filter(
      (_, i) => i % 3 === 0
    ),
    [10, 20, 30, 40]
  );
});

test('直传 PSD：剪贴纹理可超出画板，画板外图层保留独立的检查入口', async () => {
  const { artboards, warnings } = await importPsd([
    {
      id: 21,
      name: '画板',
      artboard: { rect: { left: 0, top: 0, right: 4, bottom: 1 } },
      children: [
        { id: 22, name: '基底', imageData: row([160, 160, 160, 160]) },
        { id: 23, name: '-h-纹理', left: -1, clipping: true, imageData: row([1, 2, 3, 4, 5, 6]) }
      ]
    },
    { id: 24, name: '辅助层', hidden: true }
  ]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(await pixels(artboards[0], 23), [
    [2, 255],
    [3, 255],
    [4, 255],
    [5, 255]
  ]);
  assert.equal(artboards[1].layers[0].name, '辅助层');
});
