import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { service } from './service.js';

test('画板评论浮层、阅读筛选、跨成员回复和标记显隐', async (t) => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'review-comments-'));
  const server = service(dir);
  await server.start();
  t.after(server.stop);
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const options = { baseURL: server.url, viewport: { width: 1280, height: 800 } };
  const admin = await browser.newContext(options),
    peer = await browser.newContext(options);
  async function post(context, route, payload) {
    const res = await context.request.post('/api' + route, payload);
    assert.ok(res.ok(), await res.text());
    return res.json();
  }
  await post(admin, '/setup', { data: { name: '设计师', password: randomUUID() } });
  const { id: project } = await post(admin, '/projects', { data: { name: '评论验收' } });
  const base = `/projects/${project}`;
  const { token } = await post(admin, base + '/invites', { data: { role: 'developer' } });
  await post(peer, `/invites/${token}/accept`, { data: { name: '研发', password: randomUUID() } });
  const board = {
    id: '1',
    name: '首页',
    width: 400,
    height: 280,
    preview: 'board.png',
    slices: []
  };
  const png = await sharp({
    create: { width: 400, height: 280, channels: 3, background: '#dbe6f1' }
  })
    .png()
    .toBuffer();
  const archive = zipSync({
    'manifest.json': strToU8(
      JSON.stringify({
        kind: 'gameui-photoshop-delivery',
        schemaVersion: 1,
        document: '首页.psd',
        coordinateSpace: 'document-pixels-to-artboard',
        scope: 'full',
        artboards: [board]
      })
    ),
    'board.png': png
  });
  const release = await post(admin, base + '/import', {
    multipart: {
      note: '验收',
      archive: { name: 'board.zip', mimeType: 'application/zip', buffer: Buffer.from(archive) }
    }
  });
  await post(admin, `/releases/${release.id}/confirm`, { data: {} });
  const details = await (await admin.request.get(`/api/releases/${release.id}`)).json();
  const boardId = details.items.find((i) => i.kind === 'board').id;
  const endpoint = `/releases/${release.id}/comments`;
  const route = `/?project=${project}&doc=${release.doc}&board=${boardId}`;
  const page = await admin.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const image = page.locator('.review-surface > img'),
    viewport = page.locator('.review-viewport');
  const editor = page.locator('.floating-comment-editor'),
    panel = page.locator('.review-side');
  const text = page.getByRole('textbox', { name: '评论内容' });
  async function inside() {
    const v = await viewport.boundingBox(),
      r = await editor.boundingBox();
    assert.ok(
      r &&
        r.x >= v.x &&
        r.y >= v.y &&
        r.x + r.width <= v.x + v.width + 1 &&
        r.y + r.height <= v.y + v.height + 1,
      JSON.stringify({ v, r })
    );
  }
  const load = async () => (await admin.request.get('/api' + endpoint + '?threads=1')).json();
  await page.goto(route);
  await btn('评论列表').click();
  await page.getByText('该设计图无评论').waitFor();
  assert.equal((await panel.boundingBox()).width, 360);
  assert.equal(await panel.locator('.comments-heading').isVisible(), false);
  const empty = await panel.locator('.comment-empty').boundingBox();
  const drawer = await panel.boundingBox();
  assert.ok(Math.abs(empty.x + empty.width / 2 - drawer.x - drawer.width / 2) <= 2);
  assert.ok(Math.abs(empty.y + empty.height / 2 - drawer.y - drawer.height / 2) <= 2);
  await page.screenshot({ path: path.join(dir, 'empty.png') });
  await btn('评论列表').click();
  await page.keyboard.press('n');
  assert.equal(await btn('评论列表').getAttribute('aria-pressed'), 'false');
  assert.equal(await btn('隐藏评论').getAttribute('aria-pressed'), 'false');
  await btn('评论列表').click();
  await btn('隐藏评论').click();
  assert.equal(await btn('显示评论').getAttribute('aria-pressed'), 'true');
  assert.equal(await btn('添加评论 (N)').getAttribute('aria-pressed'), 'true');
  await image.click({ position: { x: 2, y: 2 } });
  await text.fill('保留这个草稿');
  page.once('dialog', (d) => d.dismiss());
  await btn('取消').click();
  assert.equal(await text.inputValue(), '保留这个草稿');
  await inside();
  page.once('dialog', (d) => d.accept());
  await text.press('Escape');
  assert.equal(await editor.isVisible(), false);
  assert.deepEqual(await load(), []);
  await btn('显示评论').click();
  await page.keyboard.press('n');
  let r = await image.boundingBox();
  // Drag backwards into the upper left; the server stores original board pixels.
  await page.mouse.move(r.x + r.width * 0.8, r.y + r.height * 0.8);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * 0.25, r.y + r.height * 0.2, { steps: 5 });
  await page.mouse.up();
  await editor.getByText('区域评论').waitFor();
  await inside();
  const grips = page.locator('.comment-grip');
  assert.equal(await grips.count(), 8);
  // Each handle must move its edge without replacing the comment or losing the text.
  await text.fill('标题区域 @研');
  await page.getByRole('option', { name: '研发', exact: true }).click();
  assert.equal(await text.inputValue(), '标题区域 @研发 ');
  const regionBox = page.locator('.comment-draft');
  const original = await regionBox.boundingBox();
  assert.ok(Math.abs(original.width / r.width - 0.55) < 0.01);
  assert.ok(Math.abs(original.height / r.height - 0.6) < 0.01);
  for (const edge of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const grip = await grips.and(page.locator(`[data-edge="${edge}"]`)).boundingBox();
    const start = await regionBox.boundingBox();
    const x = grip.x + grip.width / 2,
      y = grip.y + grip.height / 2;
    const dx = edge.includes('w') ? 5 : edge.includes('e') ? -5 : 0;
    const dy = edge.includes('n') ? 5 : edge.includes('s') ? -5 : 0;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 3 });
    await page.mouse.up();
    const end = await regionBox.boundingBox();
    if (dx) assert.ok(end.width < start.width, edge);
    if (dy) assert.ok(end.height < start.height, edge);
  }
  await page.screenshot({ path: path.join(dir, 'handles.png') });
  const west = await grips.and(page.locator('[data-edge="w"]')).boundingBox();
  await page.mouse.move(west.x + west.width / 2, west.y + west.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x - 20, west.y + west.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.ok(Math.abs((await regionBox.boundingBox()).x - r.x) <= 1);
  await btn('缩放比例').click();
  await btn('200%').click();
  await inside();
  assert.equal(await text.inputValue(), '标题区域 @研发 ');
  const zoomed = await image.boundingBox(),
    selected = await regionBox.boundingBox();
  const expected = {
    x: ((selected.x - zoomed.x) / zoomed.width) * board.width,
    y: ((selected.y - zoomed.y) / zoomed.height) * board.height,
    w: (selected.width / zoomed.width) * board.width,
    h: (selected.height / zoomed.height) * board.height
  };
  await page.screenshot({ path: path.join(dir, 'region.png') });
  await btn('发送评论').click();
  await page.locator('.comment-body').getByText('标题区域').waitFor();
  const [region] = await load();
  assert.equal(region.body, '标题区域 @研发');
  const inbox = async (context) => (await context.request.get('/api/me/design-updates')).json();
  assert.equal(
    (await inbox(peer)).filter((n) => n.board === boardId && n.note === region.body).length,
    1
  );
  assert.deepEqual(await inbox(admin), []);
  for (const [key, value] of Object.entries(expected))
    assert.ok(Math.abs(region[key] - value) <= 1, key + ' ' + region[key]);
  await page.keyboard.press('n');
  const frame = await viewport.boundingBox();
  r = await image.boundingBox();
  assert.equal(await btn('添加评论 (N)').getAttribute('aria-pressed'), 'true');
  await page.mouse.click(
    Math.min(r.x + r.width, frame.x + frame.width) - 12,
    Math.min(r.y + r.height, frame.y + frame.height) - 8
  );
  await editor.getByText('点评论').waitFor();
  await inside();
  await text.fill('右下角');
  await post(peer, endpoint, { data: { board: boardId, x: 40, y: 20, body: '需要确认' } });
  const thread = page.locator('.comment-row').filter({ hasText: '需要确认' });
  await thread.waitFor();
  assert.equal(await text.inputValue(), '右下角');
  await btn('发送评论').click();
  await page.getByText('右下角', { exact: true }).waitFor();
  const point = (await load()).find((c) => c.body === '右下角');
  assert.deepEqual([point.w, point.h], [0, 0]);
  await btn('未读').click();
  assert.equal(await page.locator('.comment-row').count(), 1);
  const pin = page.locator('.pin');
  assert.equal(await pin.count(), 1);
  async function css(locator, property) {
    return locator.evaluate((n, p) => getComputedStyle(n)[p], property);
  }
  assert.equal(await css(pin, 'backgroundColor'), 'rgb(40, 120, 255)');
  assert.equal(await css(btn('未读'), 'backgroundColor'), 'rgb(255, 255, 255)');
  assert.equal(await css(btn('未读'), 'color'), 'rgb(34, 104, 217)');
  assert.equal(
    await css(panel.locator('.comment-filters'), 'backgroundColor'),
    'rgb(243, 244, 246)'
  );
  assert.equal(await css(thread, 'borderRadius'), '10px');
  assert.equal(await css(thread, 'backgroundColor'), 'rgb(250, 251, 252)');
  await pin.press('Enter');
  await page.getByText('暂无未读评论').waitFor();
  await btn('已读').click();
  await thread.getByRole('button', { name: '回复', exact: true }).click();
  const reply = page.getByLabel('回复内容');
  await reply.fill('@设');
  await reply.press('Enter');
  assert.equal(await reply.inputValue(), '@设计师 ');
  await reply.press('End');
  await reply.pressSequentially('ok');
  // An incoming board comment must preserve the reply field and caret.
  await post(peer, endpoint, { data: { board: boardId, x: 10, y: 10, body: '另一个问题' } });
  await page.locator('.review-comments[data-count="4"]').waitFor();
  assert.equal(await reply.inputValue(), '@设计师 ok');
  assert.equal(await reply.evaluate((n) => document.activeElement === n), true);
  await btn('发送回复').click();
  await thread.getByText('@设计师 ok', { exact: true }).waitFor();
  const remote = await (await peer.request.get('/api' + endpoint + '?threads=1')).json();
  assert.equal(remote.find((c) => c.body === '需要确认').isRead, false);
  await btn('隐藏评论').click();
  await thread.locator('.comment-preview').click();
  assert.equal(await page.locator('.annotation').isVisible(), false);
  const divider = page.getByRole('separator', { name: '调整检查栏宽度' });
  await divider.press('ArrowLeft');
  assert.equal((await panel.boundingBox()).width, 376);
  await page.reload();
  await thread.getByText('@设计师 ok', { exact: true }).waitFor();
  assert.equal(await btn('已读').getAttribute('aria-pressed'), 'true');
  assert.equal(await btn('显示评论').getAttribute('aria-pressed'), 'true');
  assert.equal((await panel.boundingBox()).width, 376);
  await btn('切图下载').click();
  assert.equal((await panel.boundingBox()).width, 376);
  await btn('评论列表').click();
  await btn('显示评论').click();
  assert.ok(await page.locator('.comment-region').isVisible());
  await page.screenshot({ path: path.join(dir, 'threads.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await btn('缩放比例').click();
  await btn('适配').click();
  await page.keyboard.press('n');
  r = await image.boundingBox();
  await page.mouse.click(r.x + r.width - 3, r.y + 2);
  await editor.waitFor();
  await inside();
  await page.screenshot({ path: path.join(dir, 'narrow.png') });
  assert.deepEqual(errors, []);
});
