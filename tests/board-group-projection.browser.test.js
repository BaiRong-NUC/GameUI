import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { service } from './service.js';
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

test('同一画板在父子分组都可定位，祖先计数、总览和画板详情一致', async (t) => {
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
