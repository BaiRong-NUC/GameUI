import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { service } from './service.js';

function png(width, height, background) {
  return sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();
}

const layer = (layerId, name, x, y, width, height) => ({ layerId, name, x, y, width, height });

async function delivery() {
  const images = {};
  const board = (id, name) => ({
    id,
    name,
    width: 32,
    height: 24,
    preview: `previews/${id}.png`,
    slices: []
  });
  const a = board('10', 'A'),
    b = board('20', 'B'),
    old = board('30', '旧包');
  images[a.preview] = await png(32, 24, '#254667');
  images[b.preview] = await png(32, 24, '#546732');
  images[old.preview] = await png(32, 24, '#442211');
  async function slice(board, rect, mode, bytes, padding = {}) {
    const file = `slices/${board.id}/${rect.layerId}.png`;
    images[file] = await bytes;
    board.slices.push({ ...rect, file, mode, ...padding });
  }
  const badge = layer(100, '-h-Badge', 5, 7, 5, 2);
  const panel = layer(200, 'Panel', 10, 14, 8, 4);
  a.layers = [
    layer(98, '上方', 0, 0, 3, 3),
    badge,
    { ...badge, layerId: 101 },
    { ...panel, layerId: 201 },
    layer(99, '下方', 0, 20, 4, 4)
  ];
  const padded = await sharp(await png(5, 2, '#ef23af'))
    .extend({
      left: 1,
      top: 1,
      right: 2,
      bottom: 1,
      background: '#00000000'
    })
    .png()
    .toBuffer();
  await slice(a, layer(100, 'Badge', 4, 6, 8, 4), 'tight', padded, {
    contentWidth: 5,
    contentHeight: 2,
    paddingLeft: 1,
    paddingTop: 1,
    paddingRight: 2,
    paddingBottom: 1
  });
  // A frame group has its own slice ID. Its ordinary child can fill the exact same frame.
  await slice(a, panel, 'frame', png(8, 4, '#aa3018'));
  b.layers = [{ ...badge }, { ...badge, layerId: 101 }, { ...badge, layerId: 102 }];
  await slice(b, layer(101, 'Badge', 5, 7, 5, 2), 'tight', png(5, 2, '#3311aa'));
  // Earlier deliveries may contain slices without a layers array or tight-padding metadata.
  await slice(old, layer(400, '旧切图', 2, 3, 4, 4), 'tight', png(4, 4, '#bb7799'));
  const manifest = {
    kind: 'gameui-photoshop-delivery',
    schemaVersion: 1,
    document: '合成.psd',
    coordinateSpace: 'document-pixels-to-artboard',
    artboards: [a, b, old]
  };
  return {
    archive: zipSync({ ...images, 'manifest.json': strToU8(JSON.stringify(manifest)) }),
    images
  };
}

test('Unity ZIP 在原图层顺序中使用同画板 PS 叶层的独立 PNG', async (t) => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-unity-'));
  const server = service(data);
  t.after(async () => {
    await server.stop();
    await fs.rm(data, { recursive: true, force: true });
  });
  await server.start();
  let cookie;
  async function request(route, body) {
    const headers = cookie ? { Cookie: cookie } : {};
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(server.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers,
      body
    });
    if (!res.ok) assert.fail(`${route} ${res.status}: ${await res.text()}`);
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  }
  await request('/setup', { name: '测试管理员', password: 'Local-unity-12345' });
  const { id: project } = await (await request('/projects', { name: '合成画板' })).json();
  const { archive, images } = await delivery();
  const form = new FormData();
  form.set('archive', new Blob([archive]), '合成.zip');
  form.set('note', '独立 PNG 与画板使用不同颜色');
  const { id: rid } = await (await request(`/projects/${project}/import`, form)).json();
  const { items } = await (await request(`/releases/${rid}`)).json();
  const boards = items.filter((i) => i.kind === 'board');
  async function layout(board) {
    const res = await request(`/releases/${rid}/boards/${board.id}/unity.zip`);
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const { elements } = JSON.parse(strFromU8(zip['manifest.json']));
    assert.equal(new Set(elements.map((e) => e.id)).size, elements.length);
    assert.deepEqual(
      Object.keys(zip)
        .filter((k) => k.startsWith('slices/'))
        .sort(),
      elements.map((e) => e.sprite).sort()
    );
    for (const e of elements) {
      const { anchorMin, anchorMax, pivot, anchoredPosition, sizeDelta } = e.rectTransform;
      assert.deepEqual(anchorMin, { x: 0.5, y: 0.5 });
      assert.deepEqual(anchorMax, { x: 0.5, y: 0.5 });
      assert.deepEqual(pivot, { x: 0.5, y: 0.5 });
      assert.deepEqual(sizeDelta, { x: e.width, y: e.height });
      // Recover the top-left pixel of the exported rectangle from Unity's centered coordinates.
      assert.equal(board.width / 2 + anchoredPosition.x - sizeDelta.x / 2, e.x);
      assert.equal(board.height / 2 - anchoredPosition.y - sizeDelta.y / 2, e.y);
      if (e.spriteKind === 'independent') {
        const source = items.find(
          (i) => i.id === e.id && i.kind === 'slice' && i.board === board.key
        );
        assert.ok(source);
        assert.deepEqual(Buffer.from(zip[e.sprite]), images['slices/' + source.path]);
        assert.deepEqual(
          [e.x, e.y, e.width, e.height],
          [source.x, source.y, source.width, source.height]
        );
      } else {
        assert.equal(e.spriteKind, 'composite-crop');
        const source = board.layers.find((layer) => layer.layerId === e.layerId);
        assert.deepEqual(
          [e.x, e.y, e.width, e.height],
          [source.x, source.y, source.width, source.height]
        );
        const rect = { left: e.x, top: e.y, width: e.width, height: e.height };
        const expected = await sharp(images[board.path]).extract(rect).png().toBuffer();
        assert.deepEqual(Buffer.from(zip[e.sprite]), expected);
      }
    }
    return elements;
  }
  const order = (elements) => elements.map((e) => [e.spriteKind, e.key ?? e.layerId]);
  await t.test('画板 A 的 #100 取带补边的独立图，保留相邻层、标记组与子层', async () => {
    const elements = await layout(boards[0]);
    assert.equal(elements.length, 6, '画板 A 应只保留一个 PS #100 节点');
    assert.deepEqual(order(elements), [
      ['independent', '200'],
      ['composite-crop', 98],
      ['independent', '100'],
      ['composite-crop', 101],
      ['composite-crop', 201],
      ['composite-crop', 99]
    ]);
    assert.deepEqual(elements[2].rectTransform.anchoredPosition, { x: -8, y: 4 });
    assert.deepEqual(elements[2].rectTransform.sizeDelta, { x: 8, y: 4 });
  });
  await t.test('画板 B 的 #100 独立于 A，同名同位置的 #101 仅在 B 配对', async () => {
    assert.deepEqual(order(await layout(boards[1])), [
      ['composite-crop', 100],
      ['independent', '101'],
      ['composite-crop', 102]
    ]);
  });
  await t.test('旧包省略普通层清单时保留独立切图', async () => {
    assert.deepEqual(order(await layout(boards[2])), [['independent', '400']]);
  });
  await t.test('已存快照缺少 PS 身份时保留同名同位置的节点', async () => {
    const old = boards[2];
    const slice = items.find((i) => i.kind === 'slice' && i.board === old.key);
    const rect = {
      name: slice.name,
      x: slice.x,
      y: slice.y,
      width: slice.width,
      height: slice.height
    };
    old.layers = [{ ...rect }, { ...rect, layerId: slice.id }, { ...rect, layerId: 400 }];
    delete slice.key;
    // The current importer requires PS IDs. Exercise older/incomplete snapshots in this temporary DB.
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
    try {
      db.prepare('UPDATE releases SET items=? WHERE id=?').run(JSON.stringify(items), rid);
    } finally {
      db.close();
    }
    assert.deepEqual(order(await layout(old)), [
      ['independent', undefined],
      ['composite-crop', undefined],
      ['composite-crop', slice.id],
      ['composite-crop', 400]
    ]);
  });
});
