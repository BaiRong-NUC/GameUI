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
