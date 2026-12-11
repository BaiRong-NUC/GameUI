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
  const options = { baseURL: server.url, locale: 'zh-CN', viewport: { width: 1280, height: 800 } };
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
  const guest = await browser.newContext(options);
  const guestInvite = await post(admin, base + '/invites', { data: { role: 'viewer' } });
  await post(guest, `/invites/${guestInvite.token}/accept`, {
    data: { name: '访客', password: randomUUID() }
  });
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
  await btn('取消').click();
  await btn('继续编辑').click();
  assert.equal(await text.inputValue(), '保留这个草稿');
  await inside();
  await text.press('Escape');
  await btn('放弃草稿').click();
  await editor.waitFor({ state: 'hidden' });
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
  await text.fill('标题区域 @研发');
  assert.equal(await editor.getByRole('option').count(), 0);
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
  assert.equal(await text.inputValue(), '标题区域 @研发');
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
  const picker = page.getByRole('dialog');
  const search = picker.getByRole('searchbox', { name: '搜索项目成员' });
  await btn('通知成员').click();
  await search.fill('研');
  await picker.getByRole('checkbox', { name: '研发', exact: true }).check();
  await search.fill('访');
  await picker.getByText('已选 1 人').waitFor();
  await picker.getByRole('button', { name: '取消' }).click();
  assert.deepEqual(await inbox(peer), []);
  await btn('通知成员').click();
  await search.fill('研');
  await picker.getByRole('checkbox', { name: '研发', exact: true }).check();
  await picker.getByRole('button', { name: '发送通知' }).click();
  await picker.waitFor({ state: 'hidden' });
  assert.deepEqual(await inbox(guest), []);
  await btn('通知成员').click();
  await search.fill('研');
  const notifiedPeer = picker.locator('.person-line').filter({ hasText: '研发' });
  await notifiedPeer.getByText('你已通知').waitFor();
  assert.equal(await notifiedPeer.getByRole('checkbox').count(), 0);
  await picker.getByRole('checkbox', { name: '通知全项目' }).check();
  await picker.getByText('已通知 1 人 · 已选 1 人').waitFor();
  await picker.getByRole('button', { name: '发送通知' }).click();
  await picker.waitFor({ state: 'hidden' });
  await btn('通知成员').click();
  await picker.getByText('已通知 2 人 · 已选 0 人').waitFor();
  assert.equal(await picker.getByRole('button', { name: '发送通知' }).isDisabled(), true);
  await picker.getByRole('button', { name: '取消' }).click();
  const recipientPage = await guest.newPage();
  await recipientPage.goto('/');
  await recipientPage.getByRole('button', { name: /信箱/ }).click();
  const card = recipientPage.locator('.inbox-item').filter({ hasText: region.body });
  await card.getByText(region.body, { exact: true }).waitFor();
  assert.doesNotMatch(await card.innerText(), /请你查看这条评论/);
  await card.getByRole('link', { name: '查看评论', exact: true }).click();
  await recipientPage.locator('.comment-bubble').getByText(region.body, { exact: true }).waitFor();
  await recipientPage.close();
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
  await page.locator('.comment-bubble').getByText('右下角', { exact: true }).waitFor();
  const point = (await load()).find((c) => c.body === '右下角');
  assert.deepEqual([point.w, point.h], [0, 0]);
  await btn('未读').click();
  assert.equal(await page.locator('.comment-row').count(), 3);
  const pin = page.locator('.pin').nth(1);
  const regionPin = page.locator('.pin').first();
  const bubble = page.locator('.comment-bubble');
  const bg = (loc) => loc.evaluate((n) => getComputedStyle(n).backgroundColor);
  assert.notEqual(await bg(regionPin), await bg(pin));
  assert.equal(await bg(thread), 'rgba(0, 0, 0, 0)');
  await regionPin.click();
  const messages = bubble.locator('.bubble-messages');
  assert.ok(await messages.evaluate((n) => n.scrollWidth <= n.clientWidth));
  await bubble.getByRole('button', { name: '第 1 条评论的更多操作' }).click();
  await bubble.getByRole('button', { name: '编辑评论' }).click();
  const dialog = page.getByRole('dialog');
  const updatedBody = '标题区域更新\n' + 'longFilename'.repeat(20);
  await dialog.getByRole('textbox').fill(updatedBody);
  await dialog.getByRole('button', { name: '保存' }).click();
  await bubble.getByText('标题区域更新').waitFor();
  for (const body of [
    bubble.locator('.bubble-message p'),
    panel.locator('.comment-body').filter({ hasText: '标题区域更新' })
  ]) {
    assert.ok(
      await body.evaluate((n) => {
        const range = document.createRange();
        range.selectNodeContents(n);
        range.setStart(n.firstChild, n.textContent.indexOf('\n') + 1);
        return range.getClientRects().length > 1 && n.scrollWidth <= n.clientWidth;
      })
    );
  }
  assert.ok(await messages.evaluate((n) => n.scrollWidth <= n.clientWidth));
  for (const dismiss of ['Escape', '关闭', '取消']) {
    await bubble.locator('.comment-more').click();
    await bubble.locator('.danger-action').click();
    await dialog.getByText('该评论下的回复都会一并删除').waitFor();
    if (dismiss === 'Escape') await page.keyboard.press('Escape');
    else if (dismiss === '关闭') await dialog.locator('#close').click();
    else await dialog.getByRole('button', { name: '取消' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await bubble.getByText('标题区域更新').waitFor();
  }
  await pin.press('Enter');
  assert.equal((await load()).find((c) => c.body === '需要确认').isRead, false);
  await bubble.getByText('需要确认').waitFor();
  assert.equal(
    await bubble.getByRole('button', { name: '编辑评论', includeHidden: true }).count(),
    0
  );
  await bubble.getByRole('button', { name: '回复', exact: true }).click();
  const reply = page.getByLabel('回复内容');
  assert.equal(await reply.getAttribute('placeholder'), '回复 研发…');
  assert.ok(await reply.evaluate((node) => parseFloat(getComputedStyle(node).outlineOffset) < 0));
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
  await bubble.getByText('@设计师 ok', { exact: true }).waitFor();
  const branch = bubble.locator('details.reply-branch');
  await branch.getByText('回复 研发', { exact: true }).waitFor();
  await branch.locator('summary').click();
  assert.equal(await branch.getByText('@设计师 ok', { exact: true }).isVisible(), false);
  await branch.locator('summary').click();
  const [replyNotice] = (await inbox(peer)).filter((item) => item.note === '@设计师 ok');
  assert.ok(replyNotice.replyId);
  const reader = await peer.newPage();
  await reader.goto('/');
  await reader.getByRole('button', { name: /信箱/ }).click();
  await reader
    .locator('.inbox-item')
    .filter({ hasText: '@设计师 ok' })
    .getByRole('link', { name: '查看评论' })
    .click();
  const child = reader.locator(`[data-reply-id="${replyNotice.replyId}"]`);
  await child.getByRole('button', { name: '回复 设计师' }).click();
  const followup = reader.getByPlaceholder('回复 设计师…');
  await followup.fill('已经改好');
  await reader.getByRole('button', { name: '发送回复' }).click();
  await reader
    .locator('.reply-branch .reply-branch')
    .getByText('已经改好', { exact: true })
    .waitFor();
  assert.equal((await inbox(admin)).filter((item) => item.note === '已经改好').length, 1);
  await reader.close();
  await bubble.getByText('已经改好', { exact: true }).waitFor();
  await bubble.screenshot({ path: path.join(dir, 'nested-replies.png') });
  const remote = await (await peer.request.get('/api' + endpoint + '?threads=1')).json();
  assert.equal(remote.find((c) => c.body === '需要确认').isRead, false);
  const threadId = (await load()).find((c) => c.body === '需要确认').id;
  await bubble.getByRole('button', { name: '标为已读' }).click();
  await bubble.waitFor({ state: 'hidden' });
  await thread.waitFor({ state: 'detached' });
  assert.equal(await page.locator(`.pin[data-comment-id="${threadId}"]`).count(), 0);
  await btn('已读').click();
  await thread.waitFor();
  assert.equal(await bg(page.locator('.pin')), 'rgb(170, 178, 192)');
  await btn('评论列表').click();
  assert.equal(await page.locator(`.pin[data-comment-id="${threadId}"]`).count(), 0);
  await btn('评论列表').click();
  await btn('隐藏评论').click();
  await thread.locator('.comment-preview').click();
  assert.equal(await page.locator('.annotation').isVisible(), false);
  const divider = page.getByRole('separator', { name: '调整检查栏宽度' });
  await divider.press('ArrowLeft');
  assert.equal((await panel.boundingBox()).width, 376);
  await page.reload();
  await thread.getByText('2 条回复').waitFor();
  assert.equal(await btn('已读').getAttribute('aria-pressed'), 'true');
  assert.equal(await btn('显示评论').getAttribute('aria-pressed'), 'true');
  assert.equal((await panel.boundingBox()).width, 376);
  await btn('切图下载').click();
  assert.equal((await panel.boundingBox()).width, 376);
  await btn('评论列表').click();
  await btn('显示评论').click();
  await page.locator('.pin').click();
  await bubble.getByRole('button', { name: '标为未读' }).click();
  await thread.waitFor({ state: 'detached' });
  await btn('未读').click();
  await thread.waitFor();
  assert.ok(await page.locator('.comment-region').isVisible());
  await page.screenshot({ path: path.join(dir, 'threads.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const memberFilter = page.getByLabel('按用户筛选');
  await memberFilter.selectOption({ label: '研发' });
  await memberFilter.click();
  const allMembers = memberFilter.locator('option').first();
  assert.equal(await allMembers.evaluate((n) => getComputedStyle(n).whiteSpace), 'nowrap');
  const optionBounds = await allMembers.boundingBox();
  assert.ok(optionBounds.width > 80 && optionBounds.x + optionBounds.width <= 390);
  await page.keyboard.press('Escape');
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
