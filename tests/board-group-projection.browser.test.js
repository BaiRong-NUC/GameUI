import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { service } from './service.js';
import { boardMoveFixture } from './scope-fixture.js';

async function setupProject(t) {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'board-groups-'));
  const server = service(data);
  await server.start();
  t.after(async () => {
    await server.stop();
    await fs.rm(data, { recursive: true, force: true });
  });
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const client = await browser.newContext({ baseURL: server.url });
  async function post(route, options) {
    const response = await client.request.post(`/api${route}`, options);
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  await post('/setup', { data: { name: '管理员', password: 'test-group-projection' } });
  const project = await post('/projects', { data: { name: '画板分组验收' } });
  const base = `/projects/${project.id}`;
  const root = await post(`${base}/groups`, { data: { name: '设计' } });
  const child = await post(`${base}/groups`, { data: { name: '首页', parentId: root.id } });
  async function member(role) {
    const context = await browser.newContext({ baseURL: server.url });
    const { token } = await post(`${base}/invites`, { data: { role } });
    const response = await context.request.post(`/api/invites/${token}/accept`, {
      data: { name: role, password: 'board-order-member' }
    });
    assert.ok(response.ok(), await response.text());
    return context;
  }
  return { client, post, project, base, root, child, member };
}

test('全览包含所有创建人的画板，文件夹只聚焦，组内排版同步给其他成员', async (t) => {
  const { client, project, base, root, child, member } = await setupProject(t);
  const artist = await member('designer');
  const viewer = await member('viewer');
  const png = await sharp({ create: { width: 180, height: 270, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  async function upload(who, name, groupId, x, y) {
    const response = await who.request.post(`/api${base}/import`, {
      multipart: { format: 'image', source: { name, mimeType: 'image/png', buffer: png } }
    });
    assert.ok(response.ok(), await response.text());
    const release = await response.json();
    const row = await (await who.request.get(`/api/releases/${release.id}`)).json();
    const { id } = row.items.find((item) => item.kind === 'board');
    if (groupId) {
      const moved = await client.request.put(`/api${base}/canvas-boards`, {
        data: { action: 'move', ids: [id], groupId }
      });
      assert.ok(moved.ok(), await moved.text());
    }
    const saved = await who.request.put(`/api/releases/${release.id}/boards/${id}/position`, {
      data: { x, y }
    });
    assert.ok(saved.ok(), await saved.text());
    return id;
  }
  const a = await upload(artist, '主图.png', root.id, -360, 170);
  const b = await upload(artist, '详情.png', child.id, 85, -50);
  const c = await upload(client, '其他.png', null, 1350, 20);
  const recent = await artist.request.put(`/api${base}/recent-folder`, {
    data: { groupId: child.id }
  });
  assert.ok(recent.ok());
  const page = await artist.newPage();
  const peer = await viewer.newPage();
  const route = `/?project=${project.id}`;
  const positions = (tab) =>
    tab
      .locator('.doc-artboard')
      .evaluateAll((cards) =>
        Object.fromEntries(cards.map(({ dataset: d }) => [d.boardId, [Number(d.x), Number(d.y)]]))
      );
  const original = { [a]: [-360, 170], [b]: [85, -50], [c]: [1350, 20] };
  for (const tab of [page, peer]) {
    tab.setDefaultTimeout(8000);
    await tab.goto(route);
    await tab.getByRole('heading', { name: '全部画板' }).waitFor();
    assert.equal(new URL(tab.url()).searchParams.has('group'), false);
    assert.deepEqual(await positions(tab), original);
    assert.equal(await tab.getByRole('button', { name: '多选', exact: true }).count(), 0);
    assert.equal(await tab.locator('.canvas-folder-frame').isVisible(), false);
  }
  const folder = (id) => page.locator(`[data-canvas-group="${id}"]`);
  const frame = page.locator('.canvas-folder-frame');
  const checkFocus = async (ids) => {
    await frame.waitFor();
    const box = await frame.boundingBox();
    const viewport = await page.locator('.project-viewport').boundingBox();
    const side = await page.locator('.sidebar').boundingBox();
    const left = side ? side.x + side.width + 16 : viewport.x;
    assert.ok(Math.abs(box.x + box.width / 2 - (left + viewport.x + viewport.width) / 2) < 1);
    assert.ok(Math.abs(box.y + box.height / 2 - (viewport.y + viewport.height / 2)) < 1);
    assert.ok(box.x > left && box.x + box.width < viewport.x + viewport.width);
    assert.ok(box.y > viewport.y && box.y + box.height < viewport.y + viewport.height);
    const cards = page.locator('.doc-artboard.in-folder');
    assert.deepEqual(
      await cards.evaluateAll((rows) => rows.map((n) => Number(n.dataset.boardId)).sort()),
      ids
    );
    for (const card of await cards.all()) {
      const rect = await card.boundingBox();
      assert.ok(rect.x >= box.x - 1 && rect.x + rect.width <= box.x + box.width + 1);
      assert.ok(rect.y >= box.y - 1 && rect.y + rect.height <= box.y + box.height + 1);
    }
  };
  await folder(root.id).click();
  await checkFocus([a, b]);
  assert.equal(
    await frame.evaluate((n) => getComputedStyle(n, '::before').borderColor),
    'rgb(40, 120, 255)'
  );
  await folder(child.id).click();
  await checkFocus([b]);
  const extend = (key) => folder(key).click({ modifiers: ['Shift'] });
  await extend('none');
  assert.equal(await frame.count(), 2);
  assert.equal(await page.locator('.group-canvas-choice[aria-pressed=true]').count(), 2);
  for (const [key, id] of [
    [child.id, b],
    ['none', c]
  ]) {
    const box = await page.locator(`.canvas-folder-frame[data-folder="${key}"]`).boundingBox();
    const card = await page.locator(`.doc-artboard[data-board-id="${id}"]`).boundingBox();
    for (const prop of ['x', 'y', 'width', 'height'])
      assert.ok(Math.abs(box[prop] - card[prop]) < 1);
  }
  await extend(root.id);
  assert.equal(await frame.count(), 3);
  assert.equal(await page.locator('.canvas-heading span').textContent(), '3 个画板');
  await extend('none');
  assert.equal(await frame.count(), 2);
  assert.equal(await folder('none').getAttribute('aria-pressed'), 'false');
  const plane = page.locator('.project-plane');
  const beforeClear = await plane.boundingBox();
  await page.locator('.project-viewport').click({ position: { x: 600, y: 12 } });
  assert.equal(await frame.count(), 0);
  assert.equal(await page.locator('.canvas-group-selected').count(), 0);
  assert.deepEqual(await plane.boundingBox(), beforeClear);
  await extend(child.id);
  await checkFocus([b]);
  await page.locator(`.doc-artboard[data-board-id="${b}"]`).click();
  assert.equal(await frame.count(), 0);
  assert.equal(await folder(child.id).getAttribute('aria-pressed'), 'false');
  await folder('none').click();
  await checkFocus([c]);
  assert.deepEqual(await positions(page), original);
  await folder(root.id).click();
  await page.getByRole('button', { name: '横向排列' }).click();
  await peer.waitForFunction(
    (id) => document.querySelector(`.doc-artboard[data-board-id="${id}"]`)?.dataset.y === '-50',
    a
  );
  const arranged = await positions(peer);
  assert.deepEqual(arranged, await positions(page));
  assert.deepEqual(arranged[c], original[c]);
  await peer.getByRole('heading', { name: '全部画板' }).waitFor();
  await checkFocus([a, b]);
  await page.getByRole('button', { name: '适配画布' }).click();
  assert.equal(await frame.isVisible(), false);
  assert.equal(new URL(page.url()).searchParams.has('group'), false);
  await page.getByRole('button', { name: '撤回', exact: true }).click();
  await peer.waitForFunction(
    (id) => document.querySelector(`.doc-artboard[data-board-id="${id}"]`)?.dataset.y === '170',
    a
  );
  assert.deepEqual(await positions(peer), original);
  await page.goBack();
  await checkFocus([a, b]);
  await page.goto(route);
  await page.getByRole('heading', { name: '全部画板' }).waitFor();
  assert.deepEqual(await positions(page), original);
});

test('有编辑权的美术能在子分组跨文件拖动，其他成员实时看到相同顺序', async (t) => {
  const { client, project, base, child, member } = await setupProject(t);
  const artist = await member('designer');
  const { pack, original } = await boardMoveFixture();
  for (const context of [artist, client]) {
    const response = await context.request.post(`/api${base}/import`, {
      multipart: {
        archive: {
          name: '设计.zip',
          mimeType: 'application/zip',
          buffer: Buffer.from(pack(['A', 'B'], 'A', original, 'full'))
        }
      }
    });
    assert.ok(response.ok(), await response.text());
  }
  const docs = await (await client.request.get(`/api${base}/documents?canvas=1`)).json();
  const [a, b, c, d] = docs
    .sort((x, y) => x.id - y.id)
    .flatMap((doc) => doc.boards.map((b) => b.id));
  const added = await client.request.put(`/api${base}/canvas-boards`, {
    data: { action: 'add', ids: [a, b, c, d], groupId: child.id }
  });
  assert.ok(added.ok(), await added.text());
  async function open(context) {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`/?project=${project.id}&group=${child.id}`);
    await page.locator('.canvas-board-link').nth(3).waitFor();
    return page;
  }
  const page = await open(artist);
  const admin = await open(client);
  const developer = await open(await member('developer'));
  const viewer = await open(await member('viewer'));
  const row = (id) => page.locator(`#file-board-${id}-${child.id}`);
  const order = (tab, ids) =>
    tab.waitForFunction(
      (expected) =>
        [...document.querySelectorAll('.canvas-board-link')]
          .map((node) => node.dataset.boardId)
          .join() === expected,
      ids.join()
    );
  assert.equal(await page.locator('.board-grip').count(), 2);
  assert.equal(await admin.locator('.board-grip').count(), 4);
  for (const tab of [developer, viewer]) assert.equal(await tab.locator('.board-grip').count(), 0);
  await row(b).click();
  assert.equal(await page.locator('.canvas-folder-frame').count(), 0);
  await row(a).dragTo(row(d));
  for (const tab of [page, admin, developer, viewer]) await order(tab, [b, c, d, a]);
  assert.equal(await row(b).getAttribute('aria-pressed'), 'true');
  await page.reload();
  await page.locator(`[data-group="${child.parentId}"]`).click();
  await page.locator(`[data-group="${child.id}"]`).click();
  await order(page, [b, c, d, a]);
  await row(a).locator('.board-grip').dragTo(row(c));
  await order(page, [b, a, c, d]);
  await row(a).press('Alt+ArrowUp');
  await order(page, [a, b, c, d]);
  await row(b).dragTo(row(c));
  await order(page, [a, c, b, d]);
  await order(viewer, [a, c, b, d]);
  await viewer.locator(`.doc-artboard[data-board-id="${a}"]`).dblclick();
  const entries = viewer
    .locator('.review-tree details')
    .filter({ hasText: '设计 / 首页' })
    .locator('.review-board-entry');
  await entries.nth(3).waitFor();
  assert.deepEqual(
    await entries.evaluateAll((nodes) => nodes.map((node) => Number(node.dataset.boardId))),
    [a, c, b, d]
  );
  await page.locator('[data-canvas-group="none"]').click();
  await order(page, [a, b, c, d]);
});

test('同一画板在父子分组都可定位，祖先计数、总览和画板详情一致', async (t) => {
  const { client, post, project, base, root, child } = await setupProject(t);
  const png = await sharp({ create: { width: 80, height: 80, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  const release = await post(`${base}/import`, {
    multipart: {
      format: 'image',
      source: { name: '原始.png', mimeType: 'image/png', buffer: png }
    }
  });
  const row = await (await client.request.get(`/api/releases/${release.id}`)).json();
  const board = row.items.find((item) => item.kind === 'board');
  async function update(action, extra = {}) {
    const response = await client.request.put(`/api${base}/canvas-boards`, {
      data: { action, ids: [board.id], ...extra }
    });
    assert.ok(response.ok(), await response.text());
  }
  await update('move', { groupId: root.id });
  await update('add', { groupId: child.id });
  await update('rename', { name: '新版首页' });
  const page = await client.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(`/?project=${project.id}`);
  const rootGroup = page.locator(`[data-canvas-group="${root.id}"]`);
  await rootGroup.click();
  const copies = page.getByRole('button', { name: '选择画板 新版首页', exact: true });
  await copies.first().waitFor();
  assert.equal(await copies.count(), 1);
  await page.locator(`[data-canvas-group="${child.id}"]`).click();
  await page.getByRole('heading', { name: '首页' }).waitFor();
  await copies.nth(1).waitFor();
  assert.equal(await copies.count(), 2);
  assert.equal(await rootGroup.locator('small').last().textContent(), '1');
  const card = page.locator('.doc-artboard');
  assert.equal(await card.count(), 1);
  await rootGroup.click();
  await page.locator('.canvas-heading').getByText('1 个画板').waitFor();
  await card.dblclick();
  await page
    .locator('.review-board-name')
    .getByText(/新版首页/)
    .waitFor();
  const entries = page.locator('.review-board-entry[aria-current="page"]');
  assert.deepEqual(await entries.allTextContents(), ['新版首页', '新版首页']);
  await update('delete');
  await page.goto(`/?project=${project.id}`);
  await page.getByText('此项目还没有画板预览', { exact: true }).waitFor();
  assert.equal(await card.count(), 0);
  assert.equal(await page.locator('.canvas-board-row, .doc-link').count(), 0);
});
