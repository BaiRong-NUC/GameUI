import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { service } from './service.js';
import { boardMoveFixture } from './scope-fixture.js';
import { initialFolder } from '../public/project-files/folder-scope.js';

test('首页依次选取单独使用的文件夹、本人最近上传位置和最近更新的可见文件夹', () => {
  const folders = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const docs = [
    { updatedAt: '2026-01-03', groupId: 2, boards: [{ id: 30, groupIds: [2] }] },
    { updatedAt: '2026-01-01', groupId: 1, boards: [{ id: 10, groupIds: [1] }] }
  ];
  assert.equal(initialFolder(docs, folders, { folder: '3', uploads: [10] }), '3');
  assert.equal(initialFolder(docs, folders, { folder: null, uploads: [99, 10] }), '1');
  assert.equal(initialFolder(docs, folders, { folder: '99', uploads: [] }), '2');
  assert.equal(initialFolder(docs, folders, { folder: 'none', uploads: [10] }), 'none');
});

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
  return { browser, server, client, post, project, base, root, child };
}

test('有编辑权的美术能在子分组跨文件拖动，其他成员实时看到相同顺序', async (t) => {
  const { browser, server, client, post, project, base, child } = await setupProject(t);
  async function member(role) {
    const context = await browser.newContext({ baseURL: server.url });
    const { token } = await post(`${base}/invites`, { data: { role } });
    const response = await context.request.post(`/api/invites/${token}/accept`, {
      data: { name: role, password: 'board-order-member' }
    });
    assert.ok(response.ok(), await response.text());
    return context;
  }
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
  await row(a).dragTo(row(d));
  for (const tab of [page, admin, developer, viewer]) await order(tab, [b, c, d, a]);
  assert.equal(await row(b).getAttribute('aria-pressed'), 'true');
  await page.reload();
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
  const { browser, server, client, post, project, base, root, child } = await setupProject(t);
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
  const copies = page.getByRole('button', { name: '选择画板 新版首页', exact: true });
  await copies.first().waitFor();
  assert.equal(await copies.count(), 1);
  await page.getByRole('button', { name: '多选', exact: true }).click();
  await page.locator(`[data-canvas-group="${child.id}"]`).click();
  await page.getByRole('heading', { name: '已选 2 个文件夹' }).waitFor();
  await copies.nth(1).waitFor();
  assert.equal(await copies.count(), 2);
  const rootGroup = page.locator(`[data-canvas-group="${root.id}"]`);
  assert.equal(await rootGroup.locator('small').last().textContent(), '1');
  const card = page.locator('.doc-artboard');
  assert.equal(await card.count(), 1);
  await page.getByRole('button', { name: '退出多选' }).click();
  await page.locator(`[data-canvas-group="${child.id}"]`).click();
  await page.getByRole('button', { name: '多选', exact: true }).click();
  await rootGroup.click();
  await page.goto(`/?project=${project.id}`);
  await page.getByRole('heading', { name: '首页' }).waitFor();
  const invite = await post(`${base}/invites`, { data: { role: 'designer' } });
  const member = await browser.newContext({ baseURL: server.url });
  const accepted = await member.request.post(`/api/invites/${invite.token}/accept`, {
    data: { name: '另一位美术', password: 'second-designer' }
  });
  assert.ok(accepted.ok(), await accepted.text());
  assert.equal((await (await member.request.get(`/api${base}/recent-folder`)).json()).folder, null);
  const memberPage = await member.newPage();
  await memberPage.goto(`/?project=${project.id}`);
  await memberPage.getByRole('heading', { name: '设计', exact: true }).waitFor();
  assert.equal(
    (await (await client.request.get(`/api${base}/recent-folder`)).json()).folder,
    String(child.id)
  );
  await member.close();
  await rootGroup.click();
  await card.dblclick();
  await page
    .locator('.review-board-name')
    .getByText(/新版首页/)
    .waitFor();
  const entries = page.locator('.review-board-entry[aria-current="page"]');
  assert.deepEqual(await entries.allTextContents(), ['新版首页', '新版首页']);
  await update('delete');
  await page.goto(`/?project=${project.id}`);
  await page.getByText('此范围还没有画板预览', { exact: true }).waitFor();
  assert.equal(await card.count(), 0);
  assert.equal(await page.locator('.canvas-board-row, .doc-link').count(), 0);
});
