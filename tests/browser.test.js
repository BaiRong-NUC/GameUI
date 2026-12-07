import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { checkBrowserCorrections } from './browser-corrections.js';
import { checkCommentNavigation } from './browser-comment-navigation.js';
import { checkScopeDialog } from './browser-scope.js';
import { unzipSync } from 'fflate';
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
    await click(artist, first ? '新增设计文件' : '为此文件导入新版');
    await click(artist, 'Photoshop 交付包');
    let uploadPath = zip;
    if (!first) {
      uploadPath = path.join(dir, 'PS导出文件夹');
      for (const [name, bytes] of Object.entries(unzipSync(fs.readFileSync(zip)))) {
        const target = path.resolve(uploadPath, name);
        assert.ok(target.startsWith(uploadPath + path.sep));
        if (name.endsWith('/')) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
      await artist.getByLabel('交付格式').selectOption('folder');
    }
    await artist.getByLabel('PS 交付包', { exact: true }).setInputFiles(uploadPath);
    const picker = artist.locator('.import-picker.has-file').first();
    await picker.getByText(path.basename(uploadPath), { exact: true }).waitFor();
    if (!first) await picker.getByText(/\d+ 个文件 · 点击更换/).waitFor();
    if (first && files.source)
      await artist.getByLabel('关联源稿（可选）').setInputFiles(files.source);
    await artist.getByLabel('版本说明').fill(note);
    await click(artist, first ? '导入为草稿' : '检查导入范围');
    if (!first) {
      const dialog = artist.getByRole('dialog');
      await dialog.getByRole('heading', { name: '核对画板更新范围' }).waitFor();
      const full = dialog.getByRole('radio', { name: '完整替换' });
      if (await full.count()) await full.check();
      await dialog.getByText('预计移除 0 个画板、0 张切图').waitFor();
      await click(artist, '确认保存草稿');
    }
    await artist.getByText('● 草稿待确认').waitFor();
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
    await click(artist, '确认并发布');
    await artist.getByText('● 已确认交付').waitFor();
  }
  await publish(files.v1, '首版画板与四张游戏切图', true);
  await publish(files.v2, '调整导航标记配色', false);
  await dev.reload();
  await dev.getByRole('tab', { name: '图层检查' }).waitFor();
  assert.equal(await dev.getByRole('button', { name: '确认交付', exact: true }).count(), 0);
  const surface = dev.locator('.surface'),
    before = Number(await surface.getAttribute('data-scale'));
  await surface.hover();
  await dev.mouse.wheel(0, -110);
  await dev.waitForFunction(
    (v) => Number(document.querySelector('.surface').dataset.scale) > v,
    before
  );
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
  await dev.locator('.inspector-footer').getByRole('link', { name: '导出 Unity 布局' }).waitFor();
  await dev.locator('.props dd').first().waitFor();
  await click(dev, '标注');
  await surface.click({ position: { x: 20, y: 20 } });
  await dev.getByLabel('标注说明').waitFor();
  await surface.click({ position: { x: 55, y: 40 } });
  assert.equal(await dev.locator('.draft-mark, .annotation-form, .pin').count(), 0);
  assert.equal(
    await dev.getByRole('button', { name: '平移', exact: true }).getAttribute('aria-pressed'),
    'true'
  );
  await click(dev, '标注');
  const box = await surface.boundingBox();
  await dev.mouse.move(box.x + box.width * 0.18, box.y + box.height * 0.4);
  await dev.mouse.down();
  await dev.mouse.move(box.x + box.width * 0.26, box.y + box.height * 0.5, { steps: 4 });
  const draft = dev.locator('.draft-mark');
  const draftColor = await draft.evaluate((node) => getComputedStyle(node).borderTopColor);
  const markerColor = (locator) =>
    locator.evaluate((node) => getComputedStyle(node, '::before').backgroundColor);
  assert.equal(await markerColor(draft), draftColor);
  await dev.mouse.up();
  assert.equal(await markerColor(dev.locator('.annotation-heading strong')), draftColor);
  await dev.getByPlaceholder('写下这处标注的说明').fill('核对地图导航标记');
  await dev.getByRole('heading', { name: '标注评论' }).click();
  assert.equal(await dev.locator('.draft-mark, .annotation-form, .pin').count(), 0);
  await click(dev, '标注');
  assert.equal(await dev.getByLabel('标注说明').inputValue(), '核对地图导航标记');
  await click(dev, '保存标注');
  await dev.getByRole('button', { name: /核对地图导航标记/ }).waitFor();
  assert.equal(
    await dev.locator('.pin').evaluate((node) => getComputedStyle(node).backgroundColor),
    draftColor
  );
  await dev.getByRole('tab', { name: '图层检查' }).click();
  await layer.click();
  await dev.screenshot({ path: path.join(dir, 'board.png') });
  await checkCommentNavigation({ admin, artist, dev, dir, click });
  await click(dev, '交付记录');
  await dev.getByRole('heading', { name: 'V1 · 变更前' }).waitFor();
  await dev.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.compare-preview img')).length === 2 &&
      Array.from(document.querySelectorAll('.compare-preview img')).every(
        (i) => i.complete && i.naturalWidth
      )
  );
  await dev.screenshot({ path: path.join(dir, 'compare.png') });
  await click(dev, '素材库');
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
    const filter = dev.getByLabel('切图变更筛选');
    await filter.selectOption('changes');
    const expected = unzipSync(fs.readFileSync(original));
    const manifest = Object.keys(expected).find((key) => key.endsWith('manifest.json'));
    const boards = JSON.parse(
      Buffer.from(expected[manifest])
        .toString()
        .replace(/^\uFEFF/, '')
    ).artboards;
    const slices = number === 2 ? [boards[0].slices[0]] : boards.flatMap((board) => board.slices);
    assert.equal(await dev.locator('.asset-grid .asset-card').count(), slices.length);
    assert.equal(await dev.locator('.asset-grid input:checked').count(), 0);
    if (number === 2) {
      await dev.locator('.asset-grid').getByRole('button', { name: '版本记录' }).click();
      const records = dev.getByRole('dialog').locator('.asset-history-row');
      await records.first().waitFor();
      assert.equal(await records.count(), 2);
      const previews = [];
      for (const [index, version] of [2, 1].entries()) {
        const record = records.nth(index);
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
    for (const slice of slices) {
      assert.deepEqual(
        actual[slice.file.replace(/^slices\//, '')],
        expected[manifest.slice(0, -13) + slice.file]
      );
    }
  }
  await click(dev, '返回最新版 V2');
  await dev.getByText(/当前最新版 V2/).waitFor();
  await click(dev, '画板检查');
  const headerPositions = () =>
    dev.locator('.file-heading h1, .content > .tabs').evaluateAll((elements) =>
      elements.map((element) => {
        const { x, y } = element.getBoundingClientRect();
        return [x, y + window.scrollY];
      })
    );
  const boardPositions = await headerPositions();
  for (const tab of ['素材库', '交付记录']) {
    await click(dev, tab);
    assert.deepEqual(await headerPositions(), boardPositions, `${tab}的文件标题和页签应与画板对齐`);
  }
  await dev.getByRole('button', { name: '修改 1', exact: true }).click();
  await dev.screenshot({ path: path.join(dir, 'release.png') });
  await checkBrowserCorrections({ admin, artist, dev, dir, click, files });
  await click(admin, '项目库');
  await checkScopeDialog({ page: admin, click, dir, files });
  assert.deepEqual(errors, []);
  console.log('浏览器验收截图和两张切图 ZIP：' + dir);
});
