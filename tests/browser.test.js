import { openReviewPanel } from './canvas-sidebar.js';
import { uploadLegacy } from './legacy-upload.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { checkBrowserCorrections } from './browser-corrections.js';
import { checkCommentNavigation } from './browser-comment-navigation.js';
import { checkScopeDialog } from './browser-scope.js';
import { strFromU8, unzipSync } from 'fflate';
import { fixture } from './fixture.js';
import { service } from './service.js';

test('真实浏览器 · 管理员邀请、美术发布、研发对比和取件', async (t) => {
  const root = path.resolve('.test-runs');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'browser-')),
    files = await fixture(dir);
  const server = service(path.join(dir, 'data'));
  await server.start();
  t.after(server.stop);
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const errors = [];
  async function page() {
    const context = await browser.newContext({
        viewport: { width: 1480, height: 900 },
        locale: 'zh-CN'
      }),
      p = await context.newPage();
    p.setDefaultTimeout(10000);
    p.on('pageerror', (e) => errors.push(e.message));
    return p;
  }
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
  async function signup(p, url, name, save) {
    await p.goto(url);
    await p.getByLabel('账号', { exact: true }).fill(name);
    await p.getByLabel('密码', { exact: true }).fill(randomUUID());
    await click(p, save);
  }
  const admin = await page();
  await signup(admin, server.url, '项目管理', '建立工作台');
  await admin.getByRole('button', { name: '新建项目', exact: true }).click();
  await admin.getByLabel('项目名称', { exact: true }).fill('雾岭勘探 · 设计组');
  await click(admin, '创建项目');
  await click(admin, '设置');
  async function join(role, name) {
    await click(admin, '邀请成员');
    await admin.getByRole('dialog').locator(`input[name="role"][value="${role}"]`).check();
    await click(admin, '生成邀请链接');
    const url = await admin.getByLabel('邀请链接').inputValue();
    await click(admin, '关闭');
    const p = await page();
    await signup(p, url, name, '设置密码并加入');
    return p;
  }
  const artist = await join('designer', '美术验收'),
    dev = await join('developer', '研发验收');
  await click(admin, '返回项目');
  async function publish(zip, note, first) {
    await uploadLegacy(artist, first, zip, first && files.source);
    if (!first) {
      const dialog = artist.getByRole('dialog');
      await dialog.getByRole('heading', { name: '核对画板更新范围' }).waitFor();
      const full = dialog.getByRole('radio', { name: '完整替换' });
      if (await full.count()) await full.check();
      await dialog.getByText('预计移除 0 个画板、0 张切图').waitFor();
      await click(artist, '确认保存草稿');
    }
    await artist
      .locator('.review-board-name')
      .filter({ hasText: first ? '版本1' : '版本2' })
      .waitFor();
    await openReviewPanel(artist, '历史版本');
    await artist.locator('.history-card.selected .branch-draft').waitFor();
    if (first) {
      await dev.goto(artist.url());
      await openReviewPanel(dev, '检查与编辑');
      await dev.getByRole('button', { name: '切图预览', exact: true }).waitFor();
      assert.equal(await dev.getByRole('link', { name: '导出 Unity 布局' }).count(), 0);
    }
    await click(artist, first ? '确认交付 V1' : '确认交付 V2');
    await artist.getByRole('dialog').getByRole('heading', { name: '交付明细' }).waitFor();
    if (!first) {
      await artist.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('.confirm-pair img')];
        return imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth);
      });
      await artist.getByText('交付 V1 · 素材 V1', { exact: true }).waitFor();
      await artist.getByText('交付 V2 · 素材 V2', { exact: true }).waitFor();
      await artist.screenshot({ path: path.join(dir, 'publish.png') });
    } else await artist.getByText('首次交付').waitFor();
    await artist.getByRole('dialog').getByRole('textbox', { name: '版本说明' }).fill(note);
    await click(artist, '确认并发布');
    await artist.locator('.history-card.selected .branch-select[aria-label*="已确认"]').waitFor();
  }
  await publish(files.v1, '首版画板与四张游戏切图', true);
  await publish(files.v2, '调整导航标记配色', false);
  await dev.goto(artist.url());
  await openReviewPanel(dev, '检查与编辑');
  assert.equal(await dev.getByRole('button', { name: '确认交付', exact: true }).count(), 0);
  const surface = dev.locator('.surface'),
    before = Number(await surface.getAttribute('data-scale'));
  await surface.hover();
  await dev.mouse.wheel(0, -110);
  await dev.waitForFunction(
    (v) => Number(document.querySelector('.surface').dataset.scale) > v,
    before
  );
  await click(dev, '缩放比例');
  await click(dev, '适配');
  if (files.real) {
    await dev
      .getByRole('button', { name: /^文字 ·/ })
      .first()
      .click();
    const swatch = dev.locator('.layer-extra').getByRole('img');
    await swatch.waitFor();
    const hex = await swatch.getAttribute('title');
    assert.match(hex, /^#[0-9a-f]{6}$/i);
    assert.equal(await swatch.locator('..').innerText(), hex);
    const rgb = hex
      .slice(1)
      .match(/../g)
      .map((pair) => parseInt(pair, 16));
    assert.equal(
      await swatch.evaluate((node) => getComputedStyle(node).backgroundColor),
      `rgb(${rgb.join(', ')})`
    );
  }
  const layer = dev
    .getByRole('button', { name: files.real ? '图层 · 指北针' : '图层 · 背景', exact: true })
    .first();
  await layer.click();
  assert.equal(await layer.getAttribute('aria-pressed'), 'true');
  const [unity] = await Promise.all([
    dev.waitForEvent('download'),
    dev.getByRole('link', { name: '导出 Unity 布局' }).click()
  ]);
  assert.match(unity.suggestedFilename(), /^unity-V2-board-\d+\.zip$/);
  const layout = unzipSync(fs.readFileSync(await unity.path()));
  assert.equal(JSON.parse(strFromU8(layout['manifest.json'])).design, 'preview.webp');
  assert.ok(layout['preview.webp']);
  assert.equal(layout['design.png'], undefined);
  await dev.locator('.props dd').first().waitFor();
  await click(dev, '添加评论 (N)');
  await surface.click({ position: { x: 20, y: 20 } });
  const composer = dev.locator('.floating-comment-editor');
  const text = composer.getByLabel('评论内容');
  await text.waitFor();
  await click(composer, '取消');
  await composer.waitFor({ state: 'hidden' });
  assert.equal(await dev.locator('.comment-draft, .pin').count(), 0);
  await click(dev, '添加评论 (N)');
  const box = await surface.boundingBox();
  await dev.mouse.move(box.x + box.width * 0.18, box.y + box.height * 0.4);
  await dev.mouse.down();
  await dev.mouse.move(box.x + box.width * 0.26, box.y + box.height * 0.5, { steps: 4 });
  const draftColor = await dev
    .locator('.comment-draft')
    .evaluate((n) => getComputedStyle(n).borderTopColor);
  await dev.mouse.up();
  await text.fill('核对地图导航标记');
  await click(dev, '历史版本');
  await click(dev, '继续编辑');
  assert.equal(await text.inputValue(), '核对地图导航标记');
  await click(dev, '发送评论');
  await dev.getByRole('button', { name: /核对地图导航标记/ }).waitFor();
  assert.equal(
    await dev.locator('.pin').evaluate((n) => getComputedStyle(n).backgroundColor),
    draftColor
  );
  await openReviewPanel(dev, '检查与编辑');
  await layer.click();
  await dev.screenshot({ path: path.join(dir, 'board.png') });
  await checkCommentNavigation({ admin, artist, dev, dir, click });
  await openReviewPanel(dev, '版本比较');
  await dev.getByRole('heading', { name: 'V1 · 变更前' }).waitFor();
  await dev.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.compare-preview img')).length === 2 &&
      Array.from(document.querySelectorAll('.compare-preview img')).every(
        (i) => i.complete && i.naturalWidth
      )
  );
  await dev.screenshot({ path: path.join(dir, 'compare.png') });
  await openReviewPanel(dev, '源稿与素材');
  await dev.getByRole('checkbox').first().check();
  await dev.getByRole('checkbox').nth(1).check();
  const [download] = await Promise.all([
    dev.waitForEvent('download'),
    dev.getByRole('link', { name: '下载所选 2 张' }).click()
  ]);
  const archive = path.join(dir, '研发取件.zip');
  await download.saveAs(archive);
  assert.equal(Object.keys(unzipSync(fs.readFileSync(archive))).length, 2);
  await dev.screenshot({ path: path.join(dir, 'assets.png') });
  // The same layer has different pixels in the two deliveries. Check the ZIP payloads too.
  for (const [number, original] of [
    [2, files.v2],
    [1, files.v1]
  ]) {
    const picker = dev.locator('.asset-heading').getByLabel('交付版本');
    await picker.selectOption({ label: `交付 V${number} · 已确认` });
    await dev.getByText(number === 2 ? /当前最新版 V2/ : /历史版本 V1/).waitFor();
    const filter = dev.getByLabel('切图筛选');
    await filter.selectOption('changes');
    const expected = unzipSync(fs.readFileSync(original));
    const manifest = Object.keys(expected).find((key) => key.endsWith('manifest.json'));
    const boards = JSON.parse(
      Buffer.from(expected[manifest])
        .toString()
        .replace(/^\uFEFF/, '')
    ).artboards;
    const all = boards.flatMap((board) =>
      board.slices.map((slice) => ({ ...slice, downloadPath: `${board.id}/${slice.name}.png` }))
    );
    const slices = number === 2 ? all.slice(0, 1) : all;
    assert.equal(await dev.locator('.asset-grid .asset-card').count(), slices.length);
    assert.equal(await dev.locator('.asset-grid input:checked').count(), 0);
    if (number === 2) {
      const [slice] = slices;
      assert.equal(await dev.locator('.asset-grid .mono').innerText(), slice.downloadPath);
      const [single] = await Promise.all([
        dev.waitForEvent('download'),
        dev.locator('.asset-grid').getByRole('link', { name: '下载', exact: true }).click()
      ]);
      assert.equal(single.suggestedFilename(), `${slice.name}.png`);
      await dev.locator('.asset-grid').getByRole('button', { name: '版本记录' }).click();
      const records = dev.getByRole('dialog').locator('.asset-history-row');
      await records.first().waitFor();
      assert.equal(await records.count(), 2);
      const previews = [];
      for (const [index, version] of [2, 1].entries()) {
        const record = records.nth(index);
        assert.equal(await record.locator('.mono').innerText(), slice.downloadPath);
        const preview = record.getByRole('img', { name: new RegExp(`V${version} 预览$`) });
        await preview.evaluate((img) => img.decode());
        const download = record.getByRole('link', { name: '下载此版本' });
        const src = await preview.getAttribute('src');
        assert.equal(src, (await download.getAttribute('href')).replace(/\/file$/, '/preview'));
        const buttonBox = await download.boundingBox();
        assert.ok((await preview.boundingBox()).x >= buttonBox.x + buttonBox.width);
        const response = await dev.request.get(new URL(src, dev.url()).href);
        previews.push(await response.body());
      }
      assert.notDeepEqual(previews[0], previews[1]);
      await dev.locator('#close').click();
    }
    const [exported] = await Promise.all([
      dev.waitForEvent('download'),
      dev.getByRole('link', { name: `导出变更切图（${slices.length}）` }).click()
    ]);
    const actual = unzipSync(fs.readFileSync(await exported.path()));
    assert.equal(Object.keys(actual).length, slices.length);
    for (const slice of slices)
      assert.deepEqual(actual[slice.downloadPath], expected[manifest.slice(0, -13) + slice.file]);
  }
  await click(dev, '返回最新版 V2');
  await dev.getByText(/当前最新版 V2/).waitFor();
  await openReviewPanel(dev, '检查与编辑');
  await openReviewPanel(dev, '版本比较');
  await dev.reload();
  await dev.locator('.review-shell .diff-groups').waitFor();
  assert.equal(await dev.locator('.file-heading').count(), 0);
  await dev.getByRole('button', { name: '修改 1', exact: true }).click();
  await dev.screenshot({ path: path.join(dir, 'release.png') });
  await checkBrowserCorrections({ admin, artist, dev, dir, click, files });
  await click(admin, '项目库');
  await checkScopeDialog({ page: admin, click, dir, files });
  assert.deepEqual(errors, []);
  console.log('浏览器验收截图和两张切图 ZIP：' + dir);
});
