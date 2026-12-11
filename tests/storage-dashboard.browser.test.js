import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { service } from './service.js';

test('普通成员可从项目库和直达链接查看存储概览，详情搜索保留全项目占比分母', async (t) => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const server = service(await fs.mkdtemp(path.join(root, 'storage-dashboard-')));
  await server.start();
  t.after(server.stop);
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: server.url,
    viewport: { width: 1440, height: 900 }
  });
  const admin = await browser.newContext({ baseURL: server.url });
  assert.ok(
    (await admin.request.post('/api/setup', { data: { name: '管理员', password: '123' } })).ok()
  );
  const invite = await admin.request.post('/api/workspace-invites');
  assert.equal(invite.status(), 201);
  const { token } = await invite.json();
  const member = await page.request.post(`/api/workspace-invites/${token}/accept`, {
    data: { name: '普通成员', password: '123' }
  });
  assert.equal(member.status(), 201);
  await page.goto('/');
  await page.getByRole('button', { name: '数据大屏', exact: true }).click();
  await page.getByText('项目存储总容量', { exact: true }).waitFor();
  const names = ['ParkingLoop', 'BusTraffic', 'Ant', 'Arrow2', 'Arrow3D', '项目'.repeat(40)];
  let projects = [...names, ...Array.from({ length: 30 }, (_, i) => `空项目${i + 1}`)].map(
    (name, i) => ({ id: i + 1, name, bytes: i === 0 ? 500_000 : 0 })
  );
  await page.route('**/api/admin/storage', (route) => {
    const projectBytes = projects.reduce((sum, p) => sum + p.bytes, 0);
    return route.fulfill({
      json: { total: 1e9, free: 8e8, other: 2e8 - projectBytes, projectBytes, projects }
    });
  });
  await page.goto('/?dashboard=storage');
  const card = page
    .locator('.capacity-card')
    .filter({ has: page.getByRole('heading', { name: '各项目存储占比' }) });
  const open = card.getByRole('button', { name: '查看详情' });
  const dialog = page.getByRole('dialog');
  const search = dialog.getByRole('searchbox');
  const refresh = page.getByRole('button', { name: '刷新', exact: true });
  await card.getByText('ParkingLoop').waitFor();
  const metrics = page.locator('.capacity-metrics strong');
  const distribution = page
    .locator('.capacity-card')
    .filter({ has: page.getByRole('heading', { name: '数据盘空间分布' }) });
  assert.deepEqual(await metrics.allTextContents(), ['800.5 MB', '500 KB', '800 MB']);
  await distribution.getByRole('img', { name: '总容量 1 GB' }).waitFor();
  assert.deepEqual(await distribution.locator('.capacity-line span').allTextContents(), [
    '项目文件',
    '服务器内文件',
    '可用空间'
  ]);
  assert.deepEqual(await distribution.locator('.capacity-line small').allTextContents(), [
    '0.05%',
    '19.95%',
    '80%'
  ]);
  assert.deepEqual(await card.locator('.capacity-line span').allTextContents(), ['ParkingLoop']);

  [500_000, 200_000, 120_000, 100_000, 60_000, 20_000].forEach((bytes, i) => {
    projects[i].bytes = bytes;
  });
  projects.reverse();
  await refresh.click();
  await card.getByText('其他 3 个项目').waitFor();
  assert.deepEqual(await card.locator('.capacity-line span').allTextContents(), [
    ...names.slice(0, 3),
    '其他 3 个项目'
  ]);
  await card.locator('.capacity-line').last().getByText('18%', { exact: true }).waitFor();
  await open.click();
  assert.equal(await dialog.getByRole('row').count(), projects.length + 1);
  const ring = dialog.getByRole('img');
  const gradient = () => ring.evaluate((n) => getComputedStyle(n).backgroundImage);
  const full = await gradient();
  assert.match(full, /^conic-gradient\(/);
  const searchTop = (await search.boundingBox()).y;
  const scroll = dialog.locator('.capacity-detail-scroll');
  const fullHeight = (await scroll.boundingBox()).height;
  await search.fill('  arRoW ');
  assert.equal(await dialog.getByRole('row').count(), 3);
  assert.ok(Math.abs((await search.boundingBox()).y - searchTop) < 1);
  assert.ok((await scroll.boundingBox()).height < fullHeight);
  await dialog.getByText('匹配 2 / 36 个项目 · 16%').waitFor();
  await dialog
    .getByRole('row', { name: /Arrow3D/ })
    .getByText('6%', { exact: true })
    .waitFor();
  assert.notEqual(await gradient(), full);
  await search.fill('空项目30');
  await dialog
    .getByRole('row', { name: /空项目30/ })
    .getByText('0 B', { exact: true })
    .waitFor();
  await search.fill('不存在');
  await dialog.getByText('没有匹配的项目').waitFor();
  await search.fill('');
  assert.equal(await gradient(), full);

  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(
    await scroll.evaluate((n) => n.scrollWidth <= n.clientWidth && n.scrollHeight > n.clientHeight)
  );
  const bounds = await dialog.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360);
  await dialog.getByRole('button', { name: '关闭' }).click();
  assert.equal(await open.evaluate((n) => document.activeElement === n), true);

  projects = projects.map((p) => ({ ...p, bytes: 0 }));
  await refresh.click();
  await card.getByText('共 36 个项目，0 个已占用存储空间。').waitFor();
  assert.deepEqual(await metrics.allTextContents(), ['800 MB', '0 B', '800 MB']);
  await open.click();
  assert.equal(await gradient(), 'none');
  assert.equal(await dialog.getByRole('row').count(), 37);
  await page.keyboard.press('Escape');
  projects = [];
  await refresh.click();
  await card.getByText('共 0 个项目，0 个已占用存储空间。').waitFor();
  await open.click();
  await dialog.getByText('暂无项目', { exact: true }).waitFor();
});
