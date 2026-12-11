import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { chromium } from 'playwright-core';

// Export frames and painted children from the 8160 × 3835 Photoshop board.
// The children share their parents' names but have different bounds.
const icons = [
  {
    name: 'home_icon_shop',
    id: 30,
    group: 2162,
    child: 2118,
    z: 18,
    x: 2699,
    y: 147,
    paint: [2699, 154, 262, 247]
  },
  {
    name: 'home_icon_home',
    id: 31,
    group: 2159,
    child: 2117,
    z: 20,
    x: 3023,
    y: 142,
    paint: [3021, 145, 266, 256]
  },
  {
    name: 'home_icon_settings',
    id: 29,
    group: 2165,
    child: 2119,
    z: 16,
    x: 3348,
    y: 148,
    paint: [3355, 157, 248, 244]
  }
];
const [shop, home, settings] = icons;

function syntheticItems() {
  const board = {
    id: 15,
    key: '2093',
    kind: 'board',
    name: '切图',
    width: 8160,
    height: 3835,
    layers: [],
    designScale: { platform: 'web', factor: 1 }
  };
  const slices = icons.map(({ name, id, group, child, z, x, y, paint }) => {
    const frame = { name, x, y, width: 262, height: 262 };
    const key = String(group);
    const [left, top, width, height] = paint;
    board.layers.push(
      { ...frame, type: 'group', layerId: group, sliceKey: key, zOrder: z },
      {
        name,
        type: 'smart-object',
        parentId: group,
        layerId: child,
        coveredBySlice: true,
        zOrder: z + 1,
        x: left,
        y: top,
        width,
        height
      }
    );
    return { ...frame, id, kind: 'slice', board: board.key, key, marked: true, mode: 'frame' };
  });
  return [board, ...slices];
}

async function openBoard(t, items, reference) {
  const board = items.find((item) => item.kind === 'board');
  const app = express();
  app.get('/fixture', (_, res) =>
    res.type('html')
      .send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><main id="app"></main><button id="close" hidden></button><output id="toast"></output>
    <script type="module">
      import { reviewShell } from '/boards/review-shell.js';
      const items = await (await fetch('/items')).json(), board = items.find(i => i.kind === 'board');
      const row = {id: 47, number: 1, items}, doc = {id: 44, groupId: null, name: board.name, boards: [board], releases: [row]};
      reviewShell(document.querySelector('#app'), {project: {id: 4, permissions: ['slice']}, doc, docs: [doc], groups: [], board, row, user: {id: 1}, openDesign() {}});
    </script></html>`)
  );
  app.get('/items', (_, res) => res.json(items));
  app.get('/api/releases/47/comments', (_, res) => res.json([]));
  const artwork = icons
    .map(
      ({ paint: [x, y, width, height] }, i) =>
        `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="24" fill="${['#e5bca8', '#b4cedb', '#c3d3b8'][i]}"/>`
    )
    .join('');
  app.get('/api/releases/47/assets/:id/preview', (req, res) => {
    if (reference)
      return res.sendFile(path.join(reference, `${Number(req.params.id)}.png`), {
        dotfiles: 'allow'
      });
    res
      .type('svg')
      .send(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${board.width}" height="${board.height}"><rect width="100%" height="100%" fill="#fafafa"/>${artwork}</svg>`
      );
  });
  app.use(express.static('public'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const browser = await chromium.launch({ channel: 'msedge' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 930 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
  await page.locator('.review-surface > img').evaluate((img) => img.decode());
  return { page, errors };
}

test('整板智能对象下的文字和切图内的文字可单独标注', async (t) => {
  const items = syntheticItems(),
    board = items[0];
  const label = {
    type: 'text',
    name: '按钮文字',
    text: '按钮文字',
    x: 1150,
    y: 740,
    width: 600,
    height: 80,
    zOrder: 20
  };
  const nested = {
    ...label,
    layerId: 203,
    name: '图标文字',
    parentId: shop.group,
    x: shop.x + 50,
    y: shop.y + 60,
    width: 130,
    height: 30
  };
  const glyph = {
    ...nested,
    layerId: 204,
    name: '独立图案',
    type: 'smart-object',
    y: nested.y + 85
  };
  board.layers.push(
    {
      type: 'smart-object',
      layerId: 200,
      zOrder: 0,
      name: '整板装饰',
      x: 0,
      y: 0,
      width: board.width,
      height: board.height
    },
    label,
    nested,
    glyph
  );
  const { page } = await openBoard(t, items);
  const rect = await page.locator('.review-surface').boundingBox();
  for (const layer of [label, nested, glyph]) {
    await page.mouse.click(
      rect.x + ((layer.x + layer.width / 2) * rect.width) / board.width,
      rect.y + ((layer.y + layer.height / 2) * rect.height) / board.height
    );
    assert.equal(
      await page.locator('.review-selection').getAttribute('data-layer-name'),
      layer.name
    );
    assert.equal(await page.locator('.review-guide').count(), 4);
  }
  const picker = page.getByTitle('选择此处的图层');
  await picker.click();
  const menu = page.locator('.review-overlapping-layers, #review-overlapping-layers').last();
  await menu.getByRole('button', { name: /整板装饰/ }).click();
  assert.equal(await page.locator('.review-selection').getAttribute('data-layer-id'), '200');
  await picker.click();
  await menu.getByRole('button', { name: /独立图案/ }).click();
  assert.equal(await page.locator('.review-selection').getAttribute('data-layer-id'), '204');
});

test('独立 PSD 的紧贴切图使用各自的标注与导出范围，多行文字和代码保留原始段落', async (t) => {
  const board = {
    ...syntheticItems()[0],
    width: 600,
    height: 480,
    reviewMarkedOnly: true,
    designScale: { platform: 'ios', factor: 1 },
    layers: []
  };
  const sprite = {
    id: 81,
    kind: 'slice',
    board: board.key,
    key: '501',
    name: '高光',
    x: 60,
    y: 80,
    width: 48,
    height: 28,
    marked: true,
    mode: 'tight'
  };
  const logical = { x: 56, y: 75, width: 61, height: 42 };
  const text = 'Keep optional ads for\rrewards';
  const range = { from: 0, to: text.length + 1, font: 'TitanOne', fontSize: 48, tracking: 20 };
  board.layers = [
    {
      ...sprite,
      kind: undefined,
      type: 'shape',
      layerId: 501,
      sliceKey: '501',
      contentBounds: logical
    },
    {
      name: '说明',
      type: 'text',
      layerId: 502,
      x: 100,
      y: 200,
      width: 360,
      height: 120,
      text,
      textStyles: [{ ...range, to: 1 }, { ...range, from: 1 }, { ...range }]
    }
  ];
  const { page, errors } = await openBoard(t, [board, sprite]);
  const image = await page.locator('.review-surface').boundingBox();
  const at = (x, y) =>
    page.mouse.click(
      image.x + (x * image.width) / board.width,
      image.y + (y * image.height) / board.height
    );
  await at(58, 77);
  const selection = page.locator('.review-selection');
  assert.equal(await selection.getAttribute('data-layer-id'), '501');
  const rect = await selection.boundingBox();
  assert.ok(Math.abs(rect.width - (logical.width * image.width) / board.width) < 0.1);
  const panel = page.locator('.review-properties');
  assert.ok(await panel.getByText('61pt', { exact: true }).isVisible());
  assert.ok(await panel.getByText('42pt', { exact: true }).isVisible());
  await panel.getByRole('button', { name: '查看所有切图' }).click();
  await page.locator('.review-slice-list').getByText('48px × 28px', { exact: true }).waitFor();
  await page.getByRole('button', { name: '标注', exact: true }).click();
  await at(220, 250);
  const content = panel.locator('.review-text-content');
  assert.equal(await content.count(), 1);
  assert.equal(await content.innerText(), 'Keep optional ads for\nrewards');
  assert.equal(await content.evaluate((n) => getComputedStyle(n).whiteSpace), 'pre-wrap');
  assert.equal(await panel.getByText('TitanOne', { exact: true }).count(), 1);
  const code = await panel.locator('pre').innerText();
  assert.ok(code.includes('Keep optional ads for\\rrewards'));
  assert.equal(code.match(/addAttributes:/g)?.length, 1);
  assert.ok(code.includes(`NSMakeRange(0, ${text.length})`));
  assert.deepEqual(errors, []);
});

test('标记切图按导出框选择，在画布缩放和单位换算后仍能测量画板及相邻切图', async (t) => {
  // The normal test is self-contained. A local capture can optionally replay the same assertions.
  const reference =
    process.env.GAMEUI_SLICE_REFERENCE && path.resolve(process.env.GAMEUI_SLICE_REFERENCE);
  const items = reference
    ? JSON.parse(await fs.readFile(path.join(reference, 'items.json'), 'utf8'))
    : syntheticItems();
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(
    path.join(root, `slice-measure-${reference ? 'reference' : 'fixture'}-`)
  );
  t.diagnostic(`Edge 截图 ${dir}`);
  const { page, errors } = await openBoard(t, items, reference);
  const screenshot = (name) => page.screenshot({ path: path.join(dir, `${name}.png`) });
  const viewport = page.locator('.review-viewport');
  const selection = page.locator('.review-selection');
  const hover = page.locator('.review-hover');
  const frame = (icon) =>
    page.locator('.review-slice-box').filter({ has: page.getByText(icon.name, { exact: true }) });
  async function pointer(icon, fx, fy, action) {
    const { x, y, width, height } = await frame(icon).boundingBox();
    await page.mouse[action](x + fx * width, y + fy * height);
  }
  async function coincides(outline, icon) {
    assert.equal(await outline.getAttribute('data-layer-name'), icon.name);
    const [actual, expected] = await Promise.all(
      [outline, frame(icon)].map((node) => node.evaluate((n) => n.getBoundingClientRect().toJSON()))
    );
    for (const edge of ['left', 'right', 'top', 'bottom'])
      assert.ok(
        Math.abs(actual[edge] - expected[edge]) <= 0.1,
        `${icon.name} ${edge}: ${actual[edge]} vs ${expected[edge]}`
      );
  }
  async function guides(expected) {
    const lines = await page
      .locator('.review-guide')
      .evaluateAll((nodes) => nodes.map((n) => [n.dataset.edge, n.innerText.trim()]));
    assert.equal(lines.length, Object.keys(expected).length);
    assert.deepEqual(Object.fromEntries(lines), expected);
  }
  const margins = { left: '2699px', right: '5199px', top: '147px', bottom: '3426px' };
  assert.equal(await frame(shop).evaluate((n) => getComputedStyle(n).borderTopStyle), 'dashed');
  await pointer(shop, 0.5, 0.5, 'click');
  await screenshot('shop-fit');
  await coincides(selection, shop);
  await guides(margins);

  // Center the three icons with a real canvas pan before using the toolbar zoom presets.
  const view = await viewport.boundingBox();
  const middle = await frame(home).boundingBox();
  await page.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  for (const percent of [25, 50, 100]) {
    await page.getByRole('button', { name: '缩放比例' }).click();
    await page.getByRole('button', { name: `${percent}%`, exact: true }).click();
    assert.equal(await page.getByTitle('缩放比例').innerText(), `${percent}%`);
    assert.ok(Math.abs((await frame(shop).boundingBox()).width - (262 * percent) / 100) <= 0.1);
    await pointer(shop, 0.45, 0.55, 'move');
    await coincides(selection, shop);
    assert.equal(await hover.count(), 0);
    await guides(margins);
    await screenshot(`shop-${percent}`);
  }
  await pointer(home, 0.5, 0.5, 'move');
  await coincides(hover, home);
  await coincides(selection, shop);
  await guides({ right: '62px' });
  const [gap, from, to] = await Promise.all([
    page.locator('.review-guide[data-edge="right"]').boundingBox(),
    selection.boundingBox(),
    hover.boundingBox()
  ]);
  assert.ok(Math.abs(gap.x - (from.x + from.width)) <= 0.1);
  assert.ok(Math.abs(gap.x + gap.width - to.x) <= 0.1);
  await screenshot('shop-to-home');
  await pointer(home, 0.5, 0.5, 'click');
  await coincides(selection, home);
  await pointer(settings, 0.5, 0.5, 'move');
  await coincides(hover, settings);
  await guides({ right: '63px' });
  await pointer(settings, 0.5, 0.5, 'click');
  await coincides(selection, settings);
  await pointer(home, 0.5, 0.5, 'move');
  await guides({ left: '63px' });
  await screenshot('settings-to-home');

  await pointer(shop, 0.5, 0.5, 'click');
  await page.getByRole('button', { name: '选择开发平台' }).click();
  const form = page.getByRole('form', { name: '开发平台设置' });
  await form.getByLabel('目标宽度').fill('4080');
  await form.getByLabel('指定宽度单位').selectOption('dp');
  await form.getByRole('button', { name: '确定' }).click();
  await coincides(selection, shop);
  await guides({ left: '1349.5dp', right: '2599.5dp', top: '73.5dp', bottom: '1713dp' });
  await pointer(home, 0.5, 0.5, 'move');
  await guides({ right: '31dp' });
  await screenshot('shop-to-home-dp');
  assert.deepEqual(errors, []);
});
