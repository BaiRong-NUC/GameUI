import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { runWorker } from '../server/infra/run-worker.js';

function row(values, alpha = []) {
  return {
    width: values.length,
    height: 1,
    data: Uint8ClampedArray.from(values.flatMap((v, i) => [v, v, v, alpha[i] ?? 255]))
  };
}

async function importPsd(children, imageData = row([10, 20, 30, 40]), psb = false) {
  const source = writePsdBuffer(
    {
      width: 4,
      height: 1,
      imageData,
      children
    },
    { psb }
  );
  return runWorker(new URL('../server/imports/standalone-worker.js', import.meta.url), {
    name: psb ? '验收.psb' : '验收.psd',
    source
  });
}

test('8192 × 10001 PSB 保留原尺寸画板、跨条带像素和独立图层', async () => {
  const width = 8192,
    height = 10001;
  const tiny = writePsdBuffer(
    {
      width: 1,
      height: 1,
      imageData: row([20]),
      children: [{ id: 123, name: '图标', imageData: row([20]) }]
    },
    { psb: true }
  );
  const { rawCompositeData, channels } = readPsd(tiny, { useRawData: true, skipThumbnail: true });
  const header = Buffer.from(tiny.subarray(0, rawCompositeData.byteOffset - tiny.byteOffset));
  header.writeUInt32BE(height, 14);
  header.writeUInt32BE(width, 18);
  const rowBytes = (2 * width) / 128;
  const table = Buffer.alloc(2 + channels * height * 4);
  table.writeUInt16BE(1);
  const planes = Buffer.alloc(channels * height * rowBytes);
  for (let c = 0; c < channels; c++) {
    for (let y = 0; y < height; y++) {
      const index = c * height + y;
      table.writeUInt32BE(rowBytes, 2 + index * 4);
      planes.fill(
        Buffer.from([129, c === 3 ? 255 : (y + 40 * c) % 256]),
        index * rowBytes,
        (index + 1) * rowBytes
      );
    }
  }
  const {
    artboards: [board],
    sourcePreview
  } = await runWorker(new URL('../server/imports/standalone-worker.js', import.meta.url), {
    name: '大画布.psb',
    source: Buffer.concat([header, table, planes])
  });
  assert.deepEqual([board.width, board.height, board.slices[0].layerId], [width, height, 123]);
  const rendered = sharp(Buffer.from(board.preview));
  const meta = await rendered.metadata();
  assert.deepEqual([meta.width, meta.height], [width, height]);
  for (const y of [511, 512, height - 1]) {
    const pixel = await rendered
      .clone()
      .extract({ left: 17, top: y, width: 1, height: 1 })
      .raw()
      .toBuffer();
    assert.deepEqual([...pixel], [y % 256, (y + 40) % 256, (y + 80) % 256, 255]);
  }
  assert.equal((await sharp(Buffer.from(sourcePreview)).metadata()).height, 1680);
});

test('透明 PSB 单主体的投影使用保存的合成像素并扩展切图边界', async () => {
  const {
    artboards: [board],
    warnings
  } = await importPsd(
    [
      {
        id: 50,
        name: '指示灯',
        left: 1,
        imageData: row([230]),
        effects: {
          dropShadow: [
            {
              enabled: true,
              size: { units: 'Pixels', value: 1 },
              angle: 0,
              distance: { units: 'Pixels', value: 1 },
              color: { r: 0, g: 0, b: 0 },
              opacity: 1,
              blendMode: 'multiply'
            }
          ]
        }
      }
    ],
    row([0, 230, 10, 0], [0, 255, 96, 0]),
    true
  );
  assert.deepEqual(warnings, []);
  const [slice] = board.slices;
  assert.deepEqual([slice.x, slice.y, slice.width, slice.height], [1, 0, 2, 1]);
  assert.equal(board.layers[0].styleDetails.dropShadow[0].distance.value, 1);
  const rendered = await sharp(Buffer.from(slice.bytes)).raw().toBuffer();
  const expected = await sharp(Buffer.from(board.preview))
    .extract({ left: 1, top: 0, width: 2, height: 1 })
    .raw()
    .toBuffer();
  assert.deepEqual(rendered, expected);
  assert.equal(rendered[7], 96);
});

test('多图层颜色叠加使用本层透明度，不带入下方背景', async () => {
  const {
    artboards: [board],
    warnings
  } = await importPsd([
    { id: 60, name: '背景', imageData: row([30, 30, 30, 30]) },
    {
      id: 61,
      name: '徽章',
      imageData: row([42], [128]),
      effects: {
        solidFill: [
          { enabled: true, color: { r: 219, g: 30, b: 75 }, opacity: 1, blendMode: 'normal' }
        ]
      }
    }
  ]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    [...(await sharp(Buffer.from(board.slices[1].bytes)).raw().toBuffer())],
    [219, 30, 75, 128]
  );
});

async function pixels(board, id) {
  const slice = board.slices.find((s) => s.layerId === id);
  assert.ok(slice, `缺少切图 ${id}`);
  const bytes = await sharp(Buffer.from(slice.bytes)).raw().toBuffer();
  return Array.from({ length: 4 }, (_, x) => {
    if (x < slice.x || x >= slice.x + slice.width || slice.y > 0) return [0, 0];
    const p = (-slice.y * slice.width + x - slice.x) * 4;
    return [bytes[p], bytes[p + 3]];
  });
}

test('组样式保留在画板，子层保持透明边缘，剪贴去色合成到基底', async () => {
  const {
    artboards: [board]
  } = await importPsd([
    { id: 10, name: '背景', imageData: row([35, 35, 35, 35]) },
    {
      id: 11,
      name: '带样式的组',
      effects: { solidFill: [{ enabled: true, color: { r: 0, g: 0, b: 255 }, opacity: 1 }] },
      children: [
        {
          id: 12,
          name: '图标',
          imageData: { width: 1, height: 1, data: Uint8ClampedArray.from([220, 80, 20, 128]) }
        },
        {
          id: 13,
          name: '去色',
          clipping: true,
          adjustment: {
            type: 'hue/saturation',
            master: { hue: 180, saturation: -100, lightness: 0 }
          }
        }
      ]
    }
  ]);
  const slice = board.slices.find((s) => s.layerId === 12);
  assert.deepEqual(
    [...(await sharp(Buffer.from(slice.bytes)).raw().toBuffer())],
    [120, 120, 120, 128]
  );
  assert.match(board.layers.find((l) => l.layerId === 12).sliceWarning, /带样式的组/);
  assert.equal(board.layers.find((l) => l.layerId === 13).coveredBySlice, true);
});

test('多图层 PSD 在透明底上生成带描边和投影的 PNG，坐标包含外部效果', async () => {
  const px = (value) => ({ units: 'Pixels', value });
  const foreground = {
    id: 71,
    name: '按钮',
    left: 4,
    top: 3,
    imageData: row([150, 150, 150]),
    effects: {
      dropShadow: [
        {
          enabled: true,
          angle: 0,
          useGlobalLight: false,
          distance: px(3),
          size: px(0),
          opacity: 0.5,
          blendMode: 'normal',
          color: { r: 0, g: 0, b: 0 }
        }
      ],
      stroke: [
        {
          enabled: true,
          position: 'outside',
          fillType: 'color',
          size: px(1),
          opacity: 1,
          blendMode: 'normal',
          color: { r: 255, g: 0, b: 0 }
        }
      ]
    }
  };
  async function render(background) {
    const imageData = {
      width: 12,
      height: 8,
      data: new Uint8ClampedArray(12 * 8 * 4).fill(background)
    };
    for (let p = 3; p < imageData.data.length; p += 4) imageData.data[p] = 255;
    const source = writePsdBuffer({
      width: 12,
      height: 8,
      imageData,
      children: [{ id: 70, name: '底色', imageData }, foreground]
    });
    const {
      artboards: [board],
      warnings
    } = await runWorker(new URL('../server/imports/standalone-worker.js', import.meta.url), {
      name: 'button.psd',
      source
    });
    assert.deepEqual(warnings, []);
    return board.slices.find((s) => s.layerId === 71);
  }
  const slice = await render(10);
  assert.deepEqual((await render(230)).bytes, slice.bytes);
  assert.deepEqual([slice.x, slice.y, slice.width, slice.height], [1, 2, 7, 3]);
  const raw = await sharp(Buffer.from(slice.bytes)).raw().toBuffer();
  function pixel(x, y) {
    const i = ((y - slice.y) * slice.width + x - slice.x) * 4;
    return [...raw.subarray(i, i + 4)];
  }
  assert.deepEqual(pixel(1, 2), [0, 0, 0, 0]);
  assert.deepEqual(pixel(1, 3), [0, 0, 0, 128]);
  assert.deepEqual(pixel(4, 2), [255, 0, 0, 255]);
  assert.deepEqual(pixel(5, 3), [150, 150, 150, 255]);
});

test('紧贴切图的投影保留 Photoshop 效果边界，画板边缘只裁掉越界部分', async () => {
  const width = 48,
    height = 40;
  const imageData = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
  const icon = {
    id: 71,
    name: '-h-图标',
    left: 15,
    top: 12,
    imageData: row([80, 80, 80]),
    effects: {
      dropShadow: [
        {
          enabled: true,
          angle: 90,
          useGlobalLight: false,
          distance: { units: 'Pixels', value: 5 },
          size: { units: 'Pixels', value: 9 },
          opacity: 1,
          blendMode: 'normal',
          color: { r: 0, g: 0, b: 0 }
        }
      ]
    }
  };
  const source = writePsdBuffer({
    width,
    height,
    imageData,
    children: [
      { id: 70, name: '底色', imageData },
      icon,
      { ...icon, id: 72, name: '-h-边缘', left: 2, top: 2 }
    ]
  });
  const {
    artboards: [board],
    warnings
  } = await runWorker(new URL('../server/imports/standalone-worker.js', import.meta.url), {
    name: '投影.psd',
    source
  });
  assert.deepEqual(warnings, []);
  for (const [id, expected, center] of [
    [71, [7, 9, 20, 18], [8, 3]],
    [72, [0, 0, 14, 17], [2, 2]]
  ]) {
    const slice = board.slices.find((s) => s.layerId === id);
    assert.deepEqual([slice.x, slice.y, slice.width, slice.height], expected);
    const { data, info } = await sharp(Buffer.from(slice.bytes))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], expected.slice(2));
    const p = (center[1] * info.width + center[0]) * 4;
    assert.deepEqual([...data.subarray(p, p + 4)], [80, 80, 80, 255]);
    assert.equal(data.at(-1), 0);
  }
});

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
  assert.deepEqual(
    grouped.artboards[0].slices.map((s) => s.layerId),
    [1, 2, 6]
  );
  assert.deepEqual(await pixels(grouped.artboards[0], 6), [
    [20, 255],
    [113, 255],
    [205, 255],
    [205, 255]
  ]);
  assert.equal(grouped.artboards[0].layers.find((l) => l.layerId === 2).coveredBySlice, true);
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
    {
      id: 14,
      name: '隐藏组',
      hidden: true,
      children: [
        { id: 15, name: '空层' },
        { id: 16, name: '组内像素', imageData: row([91]) }
      ]
    },
    { id: 17, name: '隐藏像素', hidden: true, imageData: row([82]) }
  ]);
  assert.deepEqual(
    (await pixels(board, 10)).map((p) => p[1]),
    [0, 255, 255, 0]
  );
  assert.deepEqual(
    board.layers.map((l) => l.layerId),
    [10, 11, 12, 13, 14, 15, 16, 17]
  );
  assert.equal(board.layers[1].type, 'group');
  assert.equal(board.layers[5].hidden, true);
  assert.equal(board.layers[5].parentId, 14);
  assert.match(board.layers[1].sliceWarning, /vibrance/);
  assert.deepEqual(
    board.slices.map((s) => s.layerId),
    [10, 16, 17]
  );
  for (const [id, value] of [
    [16, 91],
    [17, 82]
  ]) {
    assert.equal(board.slices.find((s) => s.layerId === id).hidden, true);
    const slice = board.slices.find((s) => s.layerId === id);
    assert.deepEqual(
      [...(await sharp(Buffer.from(slice.bytes)).raw().toBuffer())],
      [value, value, value, 255]
    );
  }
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

for (const psb of [false, true]) {
  test(`直传 ${psb ? 'PSB' : 'PSD'}：框选组保留透明留白，清除两种预览中的可见辅助框`, async () => {
    const {
      artboards: [board],
      sourcePreview,
      warnings
    } = await importPsd(
      [
        { id: 9, name: '-slice-普通美术', imageData: row([42]) },
        {
          id: 10,
          name: '-S-  图标  ',
          children: [
            {
              id: 11,
              name: '嵌套组',
              children: [{ id: 12, name: '-h-前景', left: 2, imageData: row([100], [128]) }]
            },
            { id: 13, name: '-slice-', left: 1, imageData: row([240, 240, 240]) }
          ]
        }
      ],
      row([42, 240, 240, 240]),
      psb
    );
    assert.deepEqual(warnings, []);
    assert.deepEqual(
      board.slices.map((s) => [s.layerId, s.name]),
      [
        [9, '-slice-普通美术'],
        [12, '前景'],
        [10, '图标']
      ]
    );
    assert.deepEqual(
      board.layers.map((l) => [l.layerId, l.name]),
      [
        [9, '-slice-普通美术'],
        [10, '图标'],
        [11, '嵌套组'],
        [12, '前景']
      ]
    );
    assert.ok(board.layers.slice(2).every((l) => l.coveredBySlice));
    assert.equal(board.layers[2].sliceKey, undefined);
    assert.equal(board.layers[3].sliceKey, '12');
    const slice = board.slices.find((s) => s.layerId === 10);
    assert.deepEqual(
      [slice.path, slice.x, slice.y, slice.width, slice.height],
      ['image/图标_10.png', 1, 0, 3, 1]
    );
    assert.deepEqual(
      [board.layers[1].sliceKey, board.layers[1].x, board.layers[1].width],
      ['10', 1, 3]
    );
    const rgba = async (bytes) => [
      ...(await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer())
    ];
    const content = [0, 0, 0, 0, 100, 100, 100, 128, 0, 0, 0, 0];
    assert.deepEqual(await rgba(slice.bytes), content);
    for (const preview of [board.preview, sourcePreview])
      assert.deepEqual(await rgba(preview), [42, 42, 42, 255, ...content]);
  });
}

test('直传偏移画板按框裁剪，隐藏辅助框保留 Photoshop 预览像素', async () => {
  const {
    artboards: [board],
    warnings
  } = await importPsd(
    [
      {
        id: 30,
        name: '画板',
        artboard: { rect: { left: 1, top: 0, right: 4, bottom: 1 } },
        children: [
          {
            id: 31,
            name: '-s-裁剪',
            children: [
              { id: 32, name: '-slice-', hidden: true, imageData: row([0, 0, 0]) },
              { id: 33, name: '内容', imageData: row([10, 20, 30, 40], [255, 0, 127, 255]) }
            ]
          }
        ]
      }
    ],
    row([9, 8, 7, 6])
  );
  assert.deepEqual(warnings, []);
  assert.equal(board.slices.length, 1);
  const [slice] = board.slices;
  assert.deepEqual([slice.layerId, slice.x, slice.y, slice.width, slice.height], [31, 0, 0, 2, 1]);
  assert.deepEqual(
    [...(await sharp(Buffer.from(slice.bytes)).raw().toBuffer())],
    [0, 0, 0, 0, 30, 30, 30, 127]
  );
  assert.deepEqual(
    [...(await sharp(Buffer.from(board.preview)).removeAlpha().raw().toBuffer())],
    [8, 8, 8, 7, 7, 7, 6, 6, 6]
  );
});

test('直传同名切图保留原始身份，普通层继续使用原始边界', async () => {
  const imageData = row([25, 80, 20], [0, 128, 0]);
  const marked = { name: '-s-Icon', imageData };
  const plain = { name: 'Icon', imageData };
  const children = [marked, plain, { name: '-h-Icon', hidden: true, children: [plain] }];
  const {
    artboards: [board]
  } = await importPsd(children);
  const {
    artboards: [edited]
  } = await importPsd([{ name: '新增层', imageData }, ...children]);
  assert.deepEqual(
    board.slices.map((s) => s.layerId),
    edited.slices.slice(1).map((s) => s.layerId)
  );
  assert.equal(new Set(board.slices.map((s) => s.path)).size, 3);
  assert.deepEqual(
    board.slices.map((s) => [s.name, s.x, s.width, !!s.hidden]),
    [
      ['Icon', 1, 1, false],
      ['Icon', 0, 3, false],
      ['Icon', 1, 1, true]
    ]
  );
});

test('标记父组与嵌套的显式切图分别交付，普通子层只参与合成', async () => {
  const {
    artboards: [board]
  } = await importPsd([
    {
      id: 91,
      name: '-s-工具栏',
      children: [
        { id: 92, name: '-slice-', hidden: true, imageData: row([0, 0, 0, 0]) },
        {
          id: 93,
          name: '控件',
          children: [
            { id: 94, name: '装饰', imageData: row([20]) },
            { id: 95, name: '-h-图标', left: 2, imageData: row([70]) }
          ]
        }
      ]
    }
  ]);
  assert.deepEqual(
    board.slices.map((s) => [s.layerId, s.name, s.x, s.width]),
    [
      [95, '图标', 2, 1],
      [91, '工具栏', 0, 4]
    ]
  );
});

test('剪贴框选组保留整框，按基底的半透明像素遮罩，画板外保持原稿', async () => {
  const {
    artboards: [board],
    sourcePreview
  } = await importPsd(
    [
      {
        id: 40,
        name: 'Panel',
        artboard: { backgroundType: 3, rect: { left: 1, top: 0, right: 4, bottom: 1 } },
        children: [
          { id: 41, name: '底', left: 2, imageData: row([40], [128]) },
          {
            id: 42,
            name: '-s-覆盖',
            clipping: true,
            children: [
              { id: 43, name: '-slice-', imageData: row([200, 200, 200, 200]) },
              { id: 44, name: '内容', left: 1, imageData: row([70, 80, 90]) }
            ]
          }
        ]
      }
    ],
    row([15, 200, 200, 200])
  );
  const expected = [0, 0, 0, 0, 80, 80, 80, 128, 0, 0, 0, 0];
  const slice = board.slices.find((s) => s.layerId === 42);
  assert.deepEqual([slice.x, slice.width], [0, 3]);
  const raw = async (bytes) => [
    ...(await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer())
  ];
  const rgba = await raw(slice.bytes);
  assert.deepEqual(
    rgba.filter((_, i) => i % 4 === 3),
    [0, 128, 0]
  );
  assert.deepEqual(rgba.slice(4, 8), expected.slice(4, 8));
  assert.deepEqual(await raw(board.preview), expected);
  assert.deepEqual(await raw(sourcePreview), [15, 15, 15, 255, ...expected]);
  assert.equal(board.layers.find((l) => l.layerId === 42).coveredBySlice, true);
});

test('框选组取 Photoshop 从上往下首个精确命名的矢量框，保留同前缀的美术像素', async () => {
  const coords = [
    [1, 0],
    [4, 0],
    [4, 1],
    [1, 1]
  ];
  const px = (value) => ({ value, units: 'Pixels' });
  const shape = {
    id: 53,
    name: '-slice-',
    vectorFill: { type: 'color', color: { r: 10, g: 180, b: 230 } },
    vectorMask: {
      paths: [
        {
          open: false,
          operation: 'combine',
          knots: coords.map(([x, y]) => ({ linked: true, points: [x, y, x, y, x, y] }))
        }
      ]
    },
    vectorOrigination: {
      keyDescriptorList: [
        {
          keyOriginType: 1,
          keyOriginShapeBoundingBox: { left: px(1), right: px(4), top: px(0), bottom: px(1) }
        }
      ]
    }
  };
  const padded = { ...shape, imageData: row([0, 0, 0, 0], [0, 255, 255, 255]) };
  const stroked = {
    ...padded,
    vectorOrigination: {
      keyDescriptorList: [
        {
          keyOriginType: 1,
          keyOriginShapeBoundingBox: { left: px(2), right: px(3), top: px(0), bottom: px(1) }
        }
      ]
    },
    vectorStroke: {
      fillEnabled: true,
      strokeEnabled: true,
      lineAlignment: 'outside',
      lineWidth: px(1)
    }
  };
  for (const vector of [
    shape,
    { ...shape, vectorOrigination: undefined },
    padded,
    { ...padded, vectorOrigination: undefined },
    stroked
  ]) {
    const {
      artboards: [board],
      sourcePreview
    } = await importPsd(
      [
        {
          id: 50,
          name: '-s-边框',
          children: [
            { id: 51, name: '-slice-', hidden: true, imageData: row([200]) },
            { id: 52, name: '-slice-shadow', left: 2, imageData: row([60], [96]) },
            vector
          ]
        }
      ],
      row([0, 230, 230, 230], [0, 255, 255, 255])
    );
    const [slice] = board.slices;
    assert.deepEqual([slice.layerId, slice.x, slice.width], [50, 1, 3]);
    assert.deepEqual(
      board.layers.map((l) => l.name),
      ['边框', '-slice-shadow']
    );
    const raw = async (bytes) => [
      ...(await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer())
    ];
    const expected = [0, 0, 0, 0, 60, 60, 60, 96, 0, 0, 0, 0];
    assert.deepEqual(await raw(slice.bytes), expected);
    for (const preview of [board.preview, sourcePreview])
      assert.deepEqual(await raw(preview), [0, 0, 0, 0, ...expected]);
  }
});

test('没有直属框时按组的无效果边界输出；尺寸旧名须与实际宽高完全一致', async () => {
  const {
    artboards: [board]
  } = await importPsd([
    {
      id: 60,
      name: '-s-默认框',
      children: [
        { id: 61, name: '-slice-shadow', imageData: row([10, 70, 10, 10], [0, 255, 0, 0]) },
        { id: 62, name: '-slice-48x48', left: 3, imageData: row([80]) },
        { id: 63, name: '-SLICE-', left: 2, imageData: row([55]) }
      ]
    },
    {
      id: 70,
      name: '-s-旧框',
      children: [
        { id: 71, name: '-slice-2x1', hidden: true, left: 2, imageData: row([230, 230]) },
        { id: 72, name: '内容', imageData: row([90, 90, 90, 90]) }
      ]
    },
    { id: 80, name: '-slice-', left: 1, imageData: row([20]) }
  ]);
  assert.deepEqual(
    board.slices.map((s) => [s.name, s.x, s.width]),
    [
      ['默认框', 0, 4],
      ['旧框', 2, 2],
      ['-slice-', 1, 1]
    ]
  );
  assert.deepEqual(await pixels(board, 60), [
    [0, 0],
    [70, 255],
    [55, 255],
    [80, 255]
  ]);
  assert.deepEqual(
    board.slices.map((s) => [s.marked, s.mode]),
    [
      [true, 'frame'],
      [true, 'frame'],
      [false, undefined]
    ]
  );
  assert.deepEqual(
    board.layers.map((l) => l.layerId),
    [60, 61, 62, 63, 70, 72, 80]
  );
});
