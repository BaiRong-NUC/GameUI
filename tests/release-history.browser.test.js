import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { service } from './service.js';

test('画板历史版本 · 侧栏与完整图改名、预览、权限和确认交付', async (t) => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-history-'));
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
  const admin = await browser.newContext({ baseURL: server.url });
  const author = await browser.newContext({
    baseURL: server.url,
    viewport: { width: 1536, height: 900 }
  });
  const viewer = await browser.newContext({ baseURL: server.url });
  async function post(client, route, options) {
    const response = await client.request.post('/api' + route, options);
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  const password = 'Test-release-name-12';
  await post(admin, '/setup', { data: { name: '管理员', password } });
  const project = await post(admin, '/projects', { data: { name: '版本验收' } });
  for (const [client, role, name] of [
    [author, 'designer', '画板作者'],
    [viewer, 'viewer', '项目成员']
  ]) {
    const invite = await post(admin, `/projects/${project.id}/invites`, { data: { role } });
    await post(client, `/invites/${invite.token}/accept`, { data: { name, password } });
  }
  async function upload(color, base) {
    const source = await sharp({
      create: { width: 60, height: 40, channels: 4, background: color }
    })
      .png()
      .toBuffer();
    return post(author, `/projects/${project.id}/import`, {
      multipart: {
        format: 'image',
        source: { name: '首页.png', mimeType: 'image/png', buffer: source },
        note: '原始交付说明',
        ...(base && { doc: String(base.doc), base: String(base.id) })
      }
    });
  }
  const first = await upload('teal');
  await post(author, `/releases/${first.id}/confirm`, { data: {} });
  const draft = await upload('gold', first);
  const read = async (id) => (await author.request.get(`/api/releases/${id}`)).json();
  const board = (await read(draft.id)).items.find((i) => i.kind === 'board');
  const url = `/?project=${project.id}&doc=${draft.doc}&board=${board.id}&tab=release`;
  const readonly = await viewer.newPage();
  await readonly.goto(url);
  await readonly.locator('.history-card.selected .branch-draft').waitFor();
  assert.equal(await readonly.locator('.history-rail .branch-more').count(), 0);
  const page = await author.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  const rail = page.locator('.history-rail');
  const current = rail.locator('.history-card.selected');
  const dialog = page.getByRole('dialog');
  const click = (root, name) => root.getByRole('button', { name, exact: true }).click();
  await current.getByText('版本2', { exact: true }).waitFor();
  assert.equal(Math.round((await page.locator('.review-side').boundingBox()).width), 304);
  assert.deepEqual(await rail.locator('.history-title strong').allTextContents(), [
    '版本2',
    '版本1'
  ]);
  await current.getByText('画板作者', { exact: true }).waitFor();
  await current.locator('time[datetime]').waitFor();
  await rail.getByText(/总占用 \d/).waitFor();
  await current.locator('.timeline-storage', { hasText: /\+\d/ }).waitFor();
  await click(current, 'V2 版本操作');
  assert.deepEqual(await current.locator(':popover-open button').allTextContents(), [
    '重命名',
    '删除'
  ]);
  await click(current, '重命名 V2');
  const name = dialog.getByLabel('版本名称');
  assert.equal(await name.inputValue(), '版本2');
  await name.fill('未保存');
  await click(dialog, '取消');
  await click(current, 'V2 版本操作');
  await click(current, '重命名 V2');
  await name.fill('夜间主题');
  await name.press('Enter');
  await current.getByText('夜间主题', { exact: true }).waitFor();
  await page.reload();
  await current.getByText('夜间主题', { exact: true }).waitFor();
  await current.locator('.branch-select').hover();
  await page.getByRole('tooltip').getByText('原始交付说明').waitFor();
  await page
    .getByRole('tooltip')
    .getByText(/^修改 [1-9]/)
    .waitFor();
  await click(rail, '⤢ 展开');
  await dialog.getByText('V2 · 夜间主题', { exact: true }).waitFor();
  await click(dialog, 'V1 版本操作');
  await click(dialog, '重命名 V1');
  await name.fill('首发');
  await click(dialog, '保存名称');
  await rail.getByText('首发', { exact: true }).waitFor();
  const confirmButton = page
    .locator('.review-history')
    .getByRole('button', { name: '确认交付 V2' });
  const bounds = await confirmButton.boundingBox();
  for (const edge of [1, bounds.height - 1]) {
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + edge);
    assert.deepEqual(await confirmButton.boundingBox(), bounds);
    assert.ok(await confirmButton.evaluate((node) => node.matches(':hover')));
  }
  await confirmButton.click();
  assert.equal(await dialog.getByLabel('版本说明').inputValue(), '原始交付说明');
  await click(dialog, '确认并发布');
  await current.getByRole('button', { name: /夜间主题.*已确认/ }).waitFor();
  assert.equal((await read(draft.id)).displayName, '夜间主题');
  await readonly.reload();
  await readonly.locator('.history-card.selected').getByText('夜间主题').waitFor();
  assert.equal(await readonly.locator('.history-rail .branch-more').count(), 0);
  await click(current, 'V2 版本操作');
  await click(current, '删除 V2');
  await dialog.getByText(/交付 V2 · 夜间主题（已确认）/).waitFor();
  await click(dialog, '确认删除');
  await current.getByText('首发', { exact: true }).waitFor();
  assert.equal((await author.request.get(`/api/releases/${draft.id}`)).status(), 404);
  assert.deepEqual(errors, []);
});
