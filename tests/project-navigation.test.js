import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { fixture } from './fixture.js';
import { service } from './service.js';

test('项目导航 · 搜索、键盘、偏好隔离、乱序响应、撤权与窄屏', async (t) => {
  const root = path.resolve('.test-runs');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'project-navigation-'));
  const server = service(path.join(dir, 'data'));
  await server.start();
  t.after(server.stop);
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const admin = await browser.newContext({ baseURL: server.url });
  const ctx = await browser.newContext({
    baseURL: server.url,
    locale: 'zh-CN',
    hasTouch: true,
    viewport: { width: 1440, height: 900 }
  });
  const password = randomUUID();
  const post = async (context, route, options) => {
    const response = await context.request.post('/api' + route, options);
    assert.ok(response.ok(), `${route}: ${await response.text()}`);
    return response.json();
  };
  await post(admin, '/setup', { data: { name: '工作台管理', password } });
  const files = await fixture(dir);
  const entries = unzipSync(fs.readFileSync(files.v1)),
    manifestPath = Object.keys(entries).find((key) => key.endsWith('manifest.json'));
  const manifest = JSON.parse(strFromU8(entries[manifestPath]).replace(/^\uFEFF/, ''));
  const names = ['雾岭勘探', '雾岭勘探', '雾岭勘探外传', '白塔'],
    docs = ['营地界面.psd', '地图界面.psd', '外传界面.psd', '白塔界面.psd'];
  const ids = [],
    releases = [];
  for (const [i, name] of names.entries()) {
    const { id } = await post(admin, '/projects', { data: { name } });
    ids.push(id);
    entries[manifestPath] = strToU8(JSON.stringify({ ...manifest, document: docs[i] }));
    const release = await post(admin, `/projects/${id}/import`, {
      multipart: {
        note: '界面首版交付',
        archive: {
          name: 'delivery.zip',
          mimeType: 'application/zip',
          buffer: Buffer.from(zipSync(entries))
        }
      }
    });
    releases.push(release.id);
    await post(admin, `/releases/${release.id}/confirm`, { data: {} });
    if (i < 3) {
      const { token } = await post(admin, `/projects/${id}/invites`, { data: { role: 'viewer' } });
      await post(ctx, `/invites/${token}/accept`, { data: { name: '项目访客', password } });
    }
  }
  const labels = [`${names[0]} · #${ids[0]}`, `${names[1]} · #${ids[1]}`, names[2], names[3]];
  const page = await ctx.newPage(),
    errors = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(e.message));
  const entry = page.getByRole('button', { name: '当前项目', exact: true });
  const dialog = page.getByRole('dialog', { name: '切换项目' });
  const search = page.getByLabel('搜索项目名称'),
    sort = page.getByLabel('项目排序');
  const choices = dialog.locator('.project-choice');
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  async function pin(label, enabled) {
    await click(`${enabled ? '置顶' : '取消置顶'} ${label}`);
    await dialog
      .getByRole('button', { name: `${enabled ? '取消置顶' : '置顶'} ${label}`, exact: true })
      .waitFor();
  }
  const open = async () => {
    await entry.click();
    await choices.first().waitFor();
    assert.ok(await search.evaluate((node) => node === document.activeElement));
  };
  const file = async (i) => {
    await page.getByRole('heading', { name: docs[i], exact: true }).waitFor();
    assert.deepEqual(await page.locator('.sidebar .doc-link').allTextContents(), [docs[i]]);
    assert.equal(new URL(page.url()).searchParams.get('project'), String(ids[i]));
  };
  const noOverflow = async () =>
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll('dialog[open]')].every(
            (d) => d.scrollWidth <= d.clientWidth
          )
      )
    );
  await page.goto('/');
  await file(0);
  await open();
  assert.deepEqual(await choices.allTextContents(), labels.slice(0, 3));
  await search.fill('外传');
  assert.deepEqual(await choices.allTextContents(), [labels[2]]);
  await search.fill('不存在的项目');
  await dialog.getByText('没有匹配的项目').waitFor();
  await page.screenshot({ path: path.join(dir, 'empty-search.png') });
  await click('清空');
  assert.deepEqual(await choices.allTextContents(), labels.slice(0, 3));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await entry.evaluate((node) => node === document.activeElement));
  await open();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await file(1);
  await open();
  await pin(labels[2], true);
  await pin(labels[1], true);
  assert.deepEqual(await choices.allTextContents(), [labels[1], labels[2], labels[0]]);
  assert.equal(await page.locator('.project-picker').textContent(), labels[1]);
  await pin(labels[1], false);
  await sort.selectOption('recent');
  assert.deepEqual(await choices.allTextContents(), [labels[2], labels[1], labels[0]]);
  await noOverflow();
  await page.screenshot({ path: path.join(dir, 'desktop.png') });
  await page.reload();
  await file(1);
  await open();
  assert.equal(await sort.inputValue(), 'recent');
  assert.deepEqual(await choices.allTextContents(), [labels[2], labels[1], labels[0]]);
  await click(labels[2]);
  await file(2);
  await open();
  await pin(labels[1], true);
  assert.deepEqual(await choices.allTextContents(), [labels[2], labels[1], labels[0]]);
  await sort.selectOption('name');
  assert.deepEqual(await choices.allTextContents(), [labels[1], labels[2], labels[0]]);
  await pin(labels[1], false);
  await sort.selectOption('recent');
  await page.keyboard.press('Escape');
  // Release genuine responses only after the next project is already on screen.
  for (const endpoint of [`/api/projects/${ids[0]}/documents`, `/api/releases/${releases[0]}`]) {
    const arrived = Promise.withResolvers(),
      resume = Promise.withResolvers();
    await page.route(
      '**' + endpoint,
      async (route) => {
        const response = await route.fetch();
        arrived.resolve();
        await resume.promise;
        await route.fulfill({ response });
      },
      { times: 1 }
    );
    await open();
    await click(labels[0]);
    await arrived.promise;
    assert.equal(await page.locator('.doc-link').count(), 0);
    await open();
    await click(labels[1]);
    await file(1);
    const finished = page.waitForEvent(
      'requestfinished',
      (r) => new URL(r.url()).pathname === endpoint
    );
    resume.resolve();
    await finished;
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    await file(1);
  }
  async function loginAs(name) {
    await click('退出');
    await page.getByLabel('账号', { exact: true }).fill(name);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await click('登录');
  }
  await loginAs('工作台管理');
  await file(1);
  await open();
  assert.equal(await sort.inputValue(), 'name');
  assert.deepEqual(await choices.allTextContents(), [labels[3], ...labels.slice(0, 3)]);
  assert.equal(await dialog.getByRole('button', { name: /^取消置顶/ }).count(), 0);
  await pin(labels[0], true);
  await page.keyboard.press('Escape');
  await loginAs('项目访客');
  await page.setViewportSize({ width: 360, height: 800 });
  await file(1);
  await noOverflow();
  await entry.tap();
  await choices.first().waitFor();
  assert.equal(await sort.inputValue(), 'recent');
  assert.deepEqual(await choices.allTextContents(), [labels[2], labels[1], labels[0]]);
  await dialog.getByRole('button', { name: '取消置顶 ' + labels[2] }).waitFor();
  await noOverflow();
  await page.screenshot({ path: path.join(dir, 'narrow.png') });
  await search.fill('外传');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await file(2);
  await noOverflow();
  await page.locator('.surface > img').evaluate((image) => image.decode());
  await page.screenshot({ path: path.join(dir, 'narrow-workspace.png') });
  const { user } = await (await ctx.request.get('/api/session')).json();
  const revoke = async (id) =>
    assert.ok((await admin.request.delete(`/api/projects/${id}/members/${user.id}`)).ok());
  await revoke(ids[2]);
  await open();
  assert.deepEqual(await choices.allTextContents(), [labels[0], labels[1]]);
  await page.keyboard.press('Escape');
  await file(0);
  await page.goto('/?project=' + ids[2]);
  await file(0);
  await open();
  await pin(labels[1], true);
  await revoke(ids[0]);
  await revoke(ids[1]);
  // An entry already visible when membership is removed must also revalidate.
  await click(labels[1]);
  await dialog.getByText('暂无可访问的项目').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: '暂无可访问的项目' }).waitFor();
  assert.equal(await entry.count(), 0);
  assert.equal(await page.locator('.doc-link').count(), 0);
  assert.equal(new URL(page.url()).searchParams.has('project'), false);
  await page.screenshot({ path: path.join(dir, 'revoked.png') });
  assert.deepEqual(errors, []);
  console.log(`项目导航浏览器验收 ${server.url} ${dir}`);
});
