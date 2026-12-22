import { openReviewPanel } from './canvas-sidebar.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { service } from './service.js';

test('图标画布透明扩边、中心点和版本导出', async (t) => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'slice-editor-'));
  const server = service(path.join(dir, 'data'));
  await server.start();
  t.after(server.stop);
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const ctx = await browser.newContext({ baseURL: server.url });
  const post = async (url, options) => {
    const response = await ctx.request.post('/api' + url, options);
    assert.ok(response.ok(), await response.text());
    return response.json();
  };
  await post('/setup', { data: { name: '设计师', password: randomUUID() } });
  const project = await post('/projects', { data: { name: '图标测试' } });
  const pixels = Buffer.alloc(250 * 250 * 4);
  for (let y = 0; y < 250; y++)
    for (let x = 0; x < 250; x++) pixels.set([x, y, 170, 255], 4 * (250 * y + x));
  const png = await sharp(pixels, { raw: { width: 250, height: 250, channels: 4 } })
    .png()
    .toBuffer();
  const original = await post(`/projects/${project.id}/import`, {
    multipart: {
      format: 'image',
      note: '图标底稿',
      source: { name: 'icon.png', mimeType: 'image/png', buffer: png }
    }
  });
  await post(`/releases/${original.id}/confirm`, { data: {} });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(`/?project=${project.id}&doc=${original.doc}`);
  await openReviewPanel(page, '检查与编辑');
  await page.locator('.surface img').click();
  await page.locator('.overlay .center-guides').waitFor();
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  await page.locator('.slice-workspace .slice-editor').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await page.getByLabel('画布宽度（px）').fill('300');
  await page.getByLabel('画布高度（px）').fill('400');
  const x = page.getByLabel('中心点 X（px）'),
    y = page.getByLabel('中心点 Y（px）');
  assert.equal(await x.inputValue(), '150');
  assert.equal(await y.inputValue(), '200');
  await page.locator('.slice-canvas img').evaluate((img) => img.decode());
  await page.locator('.slice-canvas').click({ position: { x: 10, y: 15 } });
  assert.notEqual(await x.inputValue(), '150');
  const preview = page.locator('.slice-canvas');
  const rect = await preview.boundingBox();
  await page.mouse.move(rect.x + 8, rect.y + 10);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.75, rect.y + rect.height * 0.25, { steps: 4 });
  assert.ok(Math.abs(Number(await x.inputValue()) - 225) < 4);
  assert.ok(Math.abs(Number(await y.inputValue()) - 100) < 4);
  await page.mouse.move(rect.x - 12, rect.y + rect.height + 12);
  await page.mouse.up();
  assert.deepEqual([await x.inputValue(), await y.inputValue()], ['0', '400']);
  async function verifyGuides(selector, exclusion) {
    const guide = page.locator(selector);
    const lines = await guide.locator('i').evaluateAll((nodes) =>
      nodes.map((line) => {
        const style = getComputedStyle(line);
        return {
          rect: line.getBoundingClientRect().toJSON(),
          style:
            line.classList.contains('guide-top') || line.classList.contains('guide-bottom')
              ? style.borderLeftStyle
              : style.borderTopStyle
        };
      })
    );
    const box = await page.locator(exclusion).boundingBox();
    assert.equal(lines.length, 4);
    for (const { rect, style } of lines) {
      assert.equal(style, 'dashed');
      assert.ok(rect.width > 0 && rect.height > 0);
      assert.ok(
        rect.right <= box.x + 1 ||
          rect.left >= box.x + box.width - 1 ||
          rect.bottom <= box.y + 1 ||
          rect.top >= box.y + box.height - 1
      );
    }
  }
  await click('恢复几何中心');
  assert.equal(await x.inputValue(), '150');
  await x.fill('55');
  await y.fill('125');
  const canvasBox = await preview.boundingBox();
  const horizontal = preview.locator('.crosshair-horizontal');
  const vertical = preview.locator('.crosshair-vertical');
  const hLine = await horizontal.boundingBox();
  const vLine = await vertical.boundingBox();
  assert.equal(await horizontal.evaluate((el) => getComputedStyle(el).borderTopStyle), 'dashed');
  assert.equal(await vertical.evaluate((el) => getComputedStyle(el).borderLeftStyle), 'dashed');
  assert.equal(hLine.x, canvasBox.x);
  assert.equal(hLine.width, canvasBox.width);
  assert.equal(vLine.y, canvasBox.y);
  assert.equal(vLine.height, canvasBox.height);
  assert.ok(Math.abs(hLine.y - canvasBox.y - (125 / 400) * canvasBox.height) < 1);
  assert.ok(Math.abs(vLine.x - canvasBox.x - (55 / 300) * canvasBox.width) < 1);
  await page.locator('.slice-editor').screenshot({ path: path.join(dir, 'editor.png') });
  await click('保存为新草稿');
  await page.locator('.slice-editor').getByRole('button', { name: '保存切图' }).waitFor();
  const [posX, posY] = await page
    .locator('.overlay .center-guides')
    .evaluate((node) =>
      ['--center-x', '--center-y'].map((key) => node.style.getPropertyValue(key))
    );
  assert.deepEqual([posX, posY], ['12%', '20%']);
  await openReviewPanel(page, '源稿与素材');
  const card = page.locator('.asset-grid .asset-card');
  const file = await card.getByRole('link', { name: '下载', exact: true }).getAttribute('href');
  const bytes = await (await ctx.request.get(file)).body();
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [300, 400, 4]);
  const expected = Buffer.alloc(300 * 400 * 4);
  for (let i = 0; i < 250; i++)
    pixels.copy(expected, ((i + 75) * 300 + 25) * 4, i * 250 * 4, (i + 1) * 250 * 4);
  assert.deepEqual(data, expected);
  const draft = Number(file.match(/releases\/(\d+)/)[1]);
  const row = await (await ctx.request.get(`/api/releases/${draft}`)).json();
  const board = row.items.find((item) => item.kind === 'board');
  const zip = unzipSync(
    await (await ctx.request.get(`/api/releases/${draft}/boards/${board.id}/unity.zip`)).body()
  );
  const [element] = JSON.parse(Buffer.from(zip['manifest.json'])).elements;
  assert.deepEqual(element.rectTransform.anchorMin, { x: 0.5, y: 0.5 });
  assert.deepEqual(element.rectTransform.anchorMax, { x: 0.5, y: 0.5 });
  assert.deepEqual(element.rectTransform.pivot, { x: 55 / 300, y: 1 - 125 / 400 });
  assert.deepEqual(element.rectTransform.anchoredPosition, { x: -95, y: 75 });
  assert.deepEqual(Buffer.from(zip[element.sprite]), bytes);
  const bundle = unzipSync(
    await (await ctx.request.get(`/api/releases/${draft}/slices.zip`)).body()
  );
  assert.deepEqual(Buffer.from(bundle['image.png']), bytes);
  await page.reload();
  await card.waitFor();
  await card.evaluate((node) => (node.style.width = '190px'));
  const actions = await card
    .locator('.asset-tools > *')
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
  assert.equal(actions.length, 3);
  assert.equal(new Set(actions.map((r) => Math.round(r.top))).size, 1);
  const cardBox = await card.boundingBox();
  assert.ok(actions.at(-1).right <= cardBox.x + cardBox.width);
  await card.getByRole('button', { name: '编辑切图' }).click();
  assert.deepEqual([await x.inputValue(), await y.inputValue()], ['55', '125']);
  await x.fill('10');
  async function saveSlice() {
    const oldForm = await page.locator('.slice-editor form').elementHandle();
    await click('保存切图');
    await oldForm.waitForElementState('hidden');
    await page.locator('.slice-editor form').waitFor();
  }
  await saveSlice();
  await openReviewPanel(page, '源稿与素材');
  await card.getByText('素材 V2').waitFor();
  const stale = await ctx.request.post(file.replace(/\/file$/, '/canvas'), {
    data: {
      width: 300,
      height: 400,
      center: { x: 0, y: 0 },
      revision: row.revision,
      confirmed: false
    }
  });
  assert.equal(stale.status(), 409);
  const before = await (await ctx.request.get(`/api/releases/${original.id}`)).json();
  assert.equal(
    before.items.some((i) => i.kind === 'slice'),
    false
  );

  const layer = { layerId: 7, name: '背包图标', x: 0, y: 0, width: 250, height: 250 };
  const slice = { ...layer, marked: true, mode: 'tight', file: 'slices/icon.png' };
  const centerLayer = {
    layerId: 200,
    name: '中心标记',
    parentId: 199,
    x: 110,
    y: 110,
    width: 30,
    height: 30
  };
  const manifest = {
    kind: 'gameui-photoshop-delivery',
    schemaVersion: 2,
    documentId: 'backpack',
    scope: 'selected',
    document: '背包.psd',
    artboards: [
      {
        id: '1',
        name: '背包',
        width: 250,
        height: 250,
        preview: 'board.png',
        layers: [
          ...Array.from({ length: 32 }, (_, i) => ({
            layerId: 100 + i,
            name: `背景 ${i}`,
            x: 0,
            y: 0,
            width: 5,
            height: 5
          })),
          layer,
          { layerId: 199, name: '标记组', type: 'group', x: 110, y: 110, width: 30, height: 30 },
          {
            layerId: 198,
            name: '备用',
            hidden: true,
            parentId: 199,
            x: 120,
            y: 120,
            width: 10,
            height: 10
          },
          centerLayer
        ],
        slices: [slice, { ...centerLayer, mode: 'tight', marked: true, file: 'center.png' }]
      }
    ]
  };
  const pack = zipSync({
    'board.png': png,
    [slice.file]: png,
    'center.png': await sharp(png).resize(30, 30).png().toBuffer(),
    'manifest.json': strToU8(JSON.stringify(manifest))
  });
  const imported = await post(`/projects/${project.id}/import`, {
    multipart: {
      note: '导入背包',
      archive: { name: 'board.zip', mimeType: 'application/zip', buffer: Buffer.from(pack) }
    }
  });
  await page.goto(`/?project=${project.id}&doc=${imported.doc}&version=${imported.id}&tab=board`);
  await openReviewPanel(page, '检查与编辑');
  await page.locator('.surface img').click();
  const active = page.getByRole('button', { name: '紧贴切图 · 中心标记', pressed: true });
  await active.waitFor();
  const activeBox = await active.boundingBox();
  const list = await page.locator('.layer-list').boundingBox();
  assert.ok(
    activeBox.y >= list.y - 1 && activeBox.y + activeBox.height <= list.y + list.height + 1
  );
  await verifyGuides('.overlay .center-guides', '.selected-layer');
  assert.equal(await page.locator('.layer-row').count(), manifest.artboards[0].layers.length);
  assert.equal(await page.getByRole('button', { name: /^紧贴切图 · / }).count(), 2);
  const viewport = await page.locator('.viewport').boundingBox();
  const cx = viewport.x + viewport.width / 2,
    cy = viewport.y + viewport.height / 2;
  const scale = await page.locator('.surface').getAttribute('data-scale');
  await page.mouse.move(cx - viewport.width / 3, cy);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx + viewport.width / 3, cy, { steps: 4 });
  await page.mouse.up({ button: 'middle' });
  const target = page.locator('.selected-layer');
  assert.ok((await target.boundingBox()).x > viewport.x + viewport.width);
  await active.click();
  const located = await target.boundingBox();
  assert.ok(Math.abs(located.x + located.width / 2 - cx) < 2);
  assert.ok(Math.abs(located.y + located.height / 2 - cy) < 2);
  assert.equal(await page.locator('.surface').getAttribute('data-scale'), scale);
  await page.getByRole('button', { name: '紧贴切图 · 背包图标', exact: true }).click();
  await page.getByLabel('画布宽度（px）').fill('240');
  await page.getByLabel('画布高度（px）').fill('301');
  await saveSlice();
  assert.deepEqual([await x.inputValue(), await y.inputValue()], ['120', '150.5']);
  const edited = await (await ctx.request.get(`/api/releases/${imported.id}`)).json();
  const sprite = edited.items.find((i) => i.kind === 'slice');
  assert.deepEqual([sprite.x, sprite.y], [5, -25]);
  const output = await (
    await ctx.request.get(`/api/releases/${imported.id}/assets/${sprite.id}/file`)
  ).body();
  const middle = await sharp(output)
    .extract({ left: 0, top: 25, width: 240, height: 250 })
    .raw()
    .toBuffer();
  assert.deepEqual(
    middle,
    await sharp(png).extract({ left: 5, top: 0, width: 240, height: 250 }).raw().toBuffer()
  );
});
