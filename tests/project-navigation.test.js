import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { fixture } from './fixture.js';
import { openCanvasBoard, openReviewPanel } from './canvas-sidebar.js';
import { service } from './service.js';

test('项目库、成员管理和设计文件 · 权限、路由、分组、乱序响应与双尺寸实屏', async (t) => {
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
  await post(admin, '/setup', { data: { name: '沈青', password } });
  const files = await fixture(dir);
  const entries = unzipSync(fs.readFileSync(files.v1)),
    manifestPath = Object.keys(entries).find((key) => key.endsWith('manifest.json'));
  const manifest = JSON.parse(strFromU8(entries[manifestPath]).replace(/^\uFEFF/, ''));
  const names = ['雾岭勘探', '雾岭勘探', '雾岭勘探外传', '白塔'],
    docs = [
      '雾岭勘探 · 营地与工坊交互全状态设计交付稿.psd',
      '地图界面.psd',
      '外传界面.psd',
      '白塔界面.psd'
    ];
  const ids = [],
    releases = [];
  for (const [i, name] of names.entries()) {
    const { id } = await post(admin, '/projects', { data: { name } });
    ids.push(id);
    if (i < 3) {
      const { token } = await post(admin, `/projects/${id}/invites`, {
        data: { role: i === 0 ? 'designer' : 'viewer' }
      });
      await post(ctx, `/invites/${token}/accept`, { data: { name: '林舟', password } });
    }
    entries[manifestPath] = strToU8(JSON.stringify({ ...manifest, document: docs[i] }));
    const release = await post(i === 0 ? ctx : admin, `/projects/${id}/import`, {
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
    // The second project has only a draft when its viewer first opens the library.
    if (i !== 1) await post(admin, `/releases/${release.id}/confirm`, { data: {} });
  }
  const labels = [`${names[0]} · #${ids[0]}`, `${names[1]} · #${ids[1]}`, names[2], names[3]];
  const member = (await (await ctx.request.get('/api/session')).json()).user;
  const patch = async (url, data) =>
    assert.ok((await admin.request.patch('/api' + url, { data })).ok());
  await patch(`/projects/${ids[2]}/lead`, { uid: null });
  const zero = await browser.newContext({ baseURL: server.url });
  const registration = await post(admin, '/workspace-invites', { data: {} });
  await post(zero, `/workspace-invites/${registration.token}/accept`, {
    data: { name: '周宁', password }
  });
  const extra = ['龙门工坊入口.psd', '地图导航.psd'];
  for (const name of extra) {
    entries[manifestPath] = strToU8(JSON.stringify({ ...manifest, document: name }));
    const uploaded = await post(ctx, `/projects/${ids[0]}/import`, {
      multipart: {
        note: '交互设计',
        archive: {
          name: 'delivery.zip',
          mimeType: 'application/zip',
          buffer: Buffer.from(zipSync(entries))
        }
      }
    });
    await post(admin, `/releases/${uploaded.id}/confirm`, { data: {} });
  }
  const documents = new Map();
  for (const pid of ids) {
    const response = await admin.request.get(`/api/projects/${pid}/documents?canvas=1`);
    assert.ok(response.ok(), await response.text());
    for (const doc of await response.json()) documents.set(doc.name, doc);
  }
  function boardRowsForDocument(scope, name) {
    const { boards } = documents.get(name);
    return scope.locator(
      boards
        .map(({ id }) => `.canvas-board-row:has(.canvas-board-link[data-board-id="${id}"])`)
        .join(', ')
    );
  }
  const page = await ctx.newPage(),
    rootPage = await admin.newPage(),
    errors = [];
  for (const p of [page, rootPage]) {
    p.setDefaultTimeout(10000);
    p.on('pageerror', (e) => errors.push(e.message));
  }
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
  const heading = (p, name) => p.getByRole('heading', { name, exact: true }).waitFor();
  const choices = page.locator('.project-choice');
  const search = page.getByLabel('搜索项目名称'),
    sort = page.getByLabel('项目排序');
  const shot = async (p, name) => {
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      '横向溢出 ' + name
    );
    await p.screenshot({ path: path.join(dir, name + '.png') });
  };
  async function verifyProjectLabel(p, id, expected, documentName, singleVisible = false) {
    for (const [size, width, height] of [
      ['desktop', 1440, 900],
      ['narrow', 360, 800]
    ]) {
      await p.setViewportSize({ width, height });
      await p.goto('/');
      const card = p.locator(`.project-choice[data-project="${id}"]`);
      await card.waitFor();
      const label = await card.innerText();
      assert.equal(label, expected);
      if (singleVisible) assert.equal(await p.locator('.project-choice').count(), 1);
      const prefix = `${size}-${singleVisible ? 'single' : 'duplicates'}-${id}`;
      await shot(p, prefix + '-library');
      await card.dblclick();
      for (const entry of ['card', 'reload', 'direct']) {
        if (entry === 'reload') await p.reload();
        if (entry === 'direct') {
          await p.goto('/');
          await p.goto('/?project=' + id);
        }
        await p.locator('.canvas-context h1').waitFor();
        if (!(await boardRowsForDocument(p, documentName).count())) {
          const response = await p.request.get(`/api/projects/${id}/documents?canvas=1`);
          const doc = (await response.json()).find((item) => item.name === documentName);
          await p
            .locator(`[data-canvas-group="${doc.groupId ?? 'none'}"]`)
            .evaluate((button) => button.click());
        }
        await boardRowsForDocument(p, documentName).first().waitFor({ state: 'attached' });
        assert.equal(new URL(p.url()).searchParams.get('project'), String(id));
        const rail = p.locator('.project-rail-title'),
          crumb = p.locator('.project-bar .crumb');
        assert.equal(await rail.count(), 0);
        assert.ok(await crumb.isVisible());
        assert.equal((await crumb.innerText()).replace(/^设计工作台\s*\/\s*/, ''), label);
        await shot(p, `${prefix}-${entry}`);
      }
      t.diagnostic(`${prefix} 卡片、刷新和直达均显示「${label}」，文件为「${documentName}」`);
    }
  }
  await page.goto('/');
  await heading(page, '项目库');
  await sort.click();
  assert.ok(await sort.evaluate((node) => node.matches(':open')));
  await page.keyboard.press('Escape');
  assert.deepEqual(await choices.allTextContents(), labels.slice(0, 3));
  assert.equal(await page.getByRole('button', { name: '新建项目' }).count(), 0);
  await click(page, labels[1]);
  await page.reload();
  await heading(page, labels[1]);
  const selectedCard = page.locator('.library-card.is-preview .project-choice[aria-pressed=true]');
  assert.equal(await selectedCard.textContent(), labels[1]);
  assert.ok(await selectedCard.evaluate((node) => document.activeElement === node));
  const statsValues = page.locator('.detail-stats[aria-busy=false] dd');
  await statsValues.first().waitFor();
  assert.deepEqual((await statsValues.allTextContents()).slice(-2), ['1', '0']);
  assert.equal((await ctx.request.get(`/api/releases/${releases[1]}`)).status(), 200);
  await post(admin, `/releases/${releases[1]}/confirm`, { data: {} });
  await search.fill('不存在');
  await heading(page, '没有匹配的项目');
  await click(page, '清空搜索');
  await search.fill('外传');
  await search.press('Enter');
  await heading(page, '全部画板');
  assert.equal(
    await page.locator('.account-bar .lead-badge, .account-bar .admin-badge').count(),
    0
  );
  assert.equal(
    await page
      .locator('.project-header-meta')
      .getByText(/项目管理员/)
      .count(),
    0
  );
  await page.locator('.project-header-meta .people-trigger').click();
  await heading(page, '项目成员');
  assert.equal(await page.getByRole('button', { name: '保存项目管理员' }).count(), 0);
  await click(page, '关闭');
  await page.reload();
  await heading(page, '全部画板');
  await click(page, '返回项目库');
  assert.equal(await search.inputValue(), '外传');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), names[2]);
  await click(page, '清空搜索');
  await click(page, '项目操作 ' + labels[1]);
  await click(page, '收藏 ' + labels[1]);
  await click(page, '项目操作 ' + labels[1]);
  await click(page, '置顶 ' + labels[1]);
  await click(page, '项目操作 ' + labels[2]);
  await click(page, '置顶 ' + labels[2]);
  const latestPin = page
    .locator('.library-card')
    .filter({ has: page.getByRole('button', { name: labels[2], exact: true }) })
    .locator('.project-pin-tab');
  await latestPin.waitFor();
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const pin = await latestPin.boundingBox();
    const more = await page.getByRole('button', { name: '项目操作 ' + labels[2] }).boundingBox();
    assert.ok(pin.x + pin.width <= more.x);
    assert.ok(Math.abs(pin.y + pin.height / 2 - (more.y + more.height / 2)) <= 1);
  }
  assert.deepEqual(await choices.allTextContents(), [labels[2], labels[1], labels[0]]);
  await sort.selectOption('favorites');
  assert.deepEqual(await choices.allTextContents(), [labels[1]]);
  await search.fill('外传');
  await heading(page, '没有匹配的项目');
  await click(page, '清空搜索');
  await sort.selectOption('recent');
  await page.reload();
  await heading(page, '项目库');
  await rootPage.goto('/');
  await heading(rootPage, '项目库');
  await rootPage.getByRole('button', { name: labels[0], exact: true }).dblclick();
  await rootPage.locator('.account-bar .admin-badge', { hasText: '管理员' }).waitFor();
  assert.equal(await rootPage.locator('.account-bar .lead-badge').count(), 0);
  const firstDocumentRows = boardRowsForDocument(rootPage, docs[0]);
  await firstDocumentRows.first().getByTitle('创建人 · 林舟', { exact: true }).waitFor();
  assert.deepEqual(
    await firstDocumentRows.locator('.file-name').allTextContents(),
    manifest.artboards.map((b) => b.name)
  );
  await rootPage.locator('.project-header-meta .people-trigger').click();
  await rootPage.getByRole('checkbox', { name: '设 林舟 为项目管理员' }).check();
  await click(rootPage, '保存项目管理员');
  await rootPage.getByRole('dialog').waitFor({ state: 'hidden' });
  await click(rootPage, '返回项目库');
  await rootPage.getByText('管理员 · 沈青、林舟', { exact: true }).waitFor();
  await page.reload();
  await heading(page, '项目库');
  assert.equal(await rootPage.getByLabel('项目排序').inputValue(), 'name');
  await click(rootPage, '项目操作 ' + labels[1]);
  assert.deepEqual(
    await rootPage.locator('.project-actions:popover-open button').allTextContents(),
    ['收藏', '置顶', '重命名', '删除']
  );
  await click(rootPage, '收藏 ' + labels[1]);
  await click(rootPage, '项目操作 ' + labels[2]);
  await click(rootPage, '置顶 ' + labels[2]);
  await click(rootPage, '设置');
  await rootPage.getByLabel('管理项目').click();
  const picker = rootPage.locator('.managed-project-options');
  assert.deepEqual((await picker.locator('button span').allTextContents()).slice(0, 2), [
    labels[2],
    labels[1]
  ]);
  await rootPage.getByRole('searchbox', { name: '搜索项目名称' }).fill(`#${ids[1]}`);
  assert.deepEqual(await picker.locator('button span').allTextContents(), [labels[1]]);
  await rootPage.keyboard.press('Escape');
  await click(rootPage, '项目库');
  assert.equal(await sort.inputValue(), 'recent');
  assert.deepEqual(await choices.allTextContents(), [labels[2], labels[1], labels[0]]);
  assert.equal(await page.locator('.project-pin-tab').count(), 2);
  assert.equal(
    await page.locator('.library-card.is-favorite .project-choice').textContent(),
    labels[1]
  );
  await click(page, '项目操作 ' + labels[2]);
  await click(page, '取消置顶 ' + labels[2]);
  await latestPin.waitFor({ state: 'detached' });
  assert.deepEqual(await choices.allTextContents(), [labels[1], labels[2], labels[0]]);
  await click(page, '项目操作 ' + labels[1]);
  assert.deepEqual(await page.locator('.project-actions:popover-open button').allTextContents(), [
    '取消收藏',
    '取消置顶'
  ]);
  await click(page, '取消置顶 ' + labels[1]);
  await click(page, '项目操作 ' + labels[1]);
  await click(page, '取消收藏 ' + labels[1]);
  await sort.selectOption('name');
  for (const [size, width, height] of [
    ['desktop', 1440, 900],
    ['narrow', 360, 800]
  ]) {
    await page.setViewportSize({ width, height });
    await search.focus();
    await search.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), labels[0]);
    assert.deepEqual(await page.locator('.library-owner').allTextContents(), [
      '管理员 · 沈青、林舟',
      '管理员 · 沈青',
      '管理员 · 沈青'
    ]);
    await shot(page, size + '-library');
    const card = page.locator('.library-card').first();
    const trigger = card.locator('.project-more');
    const firstPaint = await trigger.evaluate(async (button) => {
      const menu = button.popoverTargetElement;
      button.click();
      const visibleBeforePosition =
        getComputedStyle(menu).visibility === 'visible' && !menu.style.top;
      await new Promise(requestAnimationFrame);
      return { visibleBeforePosition, visibility: getComputedStyle(menu).visibility };
    });
    assert.deepEqual(firstPaint, { visibleBeforePosition: false, visibility: 'visible' });
    const menu = card.locator('.project-actions:popover-open');
    await page.waitForFunction(
      () => document.querySelector('.project-actions:popover-open')?.style.left
    );
    const box = await menu.boundingBox();
    const anchor = await (size === 'desktop' ? card : trigger).boundingBox();
    if (size === 'desktop') {
      assert.ok(Math.abs(box.x - anchor.x - anchor.width - 6) <= 1);
      assert.ok(Math.abs(box.y - anchor.y) <= 1);
    } else {
      assert.ok(Math.abs(box.x + box.width - anchor.x - anchor.width) <= 1);
      assert.ok(Math.abs(box.y - anchor.y - anchor.height - 6) <= 1);
    }
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await click(page, '项目操作 ' + labels[0]);
  assert.deepEqual(await page.locator('.project-actions:popover-open button').allTextContents(), [
    '收藏',
    '置顶',
    '重命名'
  ]);
  await click(page, '重命名项目 ' + labels[0]);
  const renameField = page.getByRole('dialog').getByLabel('项目名称');
  const original = await renameField.inputValue();
  await renameField.fill('导航改名验证');
  await click(page, '保存名称');
  await click(page, '项目操作 导航改名验证');
  await click(page, '重命名项目 导航改名验证');
  await renameField.fill(original);
  await click(page, '保存名称');
  await page.getByRole('button', { name: labels[0], exact: true }).dblclick();
  await page.locator('.project-header-meta .people-trigger').click();
  for (const name of ['沈青', '林舟'])
    await page
      .locator('.person-line')
      .filter({ has: page.getByText(name, { exact: true }) })
      .getByText(name === '沈青' ? '管理员' : '项目管理员', { exact: true })
      .waitFor();
  await click(page, '关闭');
  await click(page, '返回项目库');
  await page.goBack();
  await page.locator('.project-header-meta .people-trigger').waitFor();
  await page.reload();
  await page.locator('.project-header-meta .people-trigger').waitFor();
  await page.goForward();
  await heading(page, '项目库');
  await page.getByRole('button', { name: labels[0], exact: true }).dblclick();
  const target = boardRowsForDocument(page, extra[1]).last();
  const targetBoardId = await target.locator('.canvas-board-link').getAttribute('data-board-id');
  await target.getByRole('button', { name: /的更多操作$/ }).click();
  await target.getByRole('button', { name: '定位画板', exact: true }).click();
  await page
    .locator(`.doc-artboard[data-board-id="${targetBoardId}"][aria-pressed="true"]`)
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.has('doc'), false);
  await openCanvasBoard(page, targetBoardId);
  assert.equal(new URL(page.url()).searchParams.get('doc'), String(documents.get(extra[1]).id));
  const bookmarked = page.url();
  await page.goBack();
  await heading(page, '全部画板');
  await page.goForward();
  await page.locator('.review-surface').waitFor();
  assert.equal(page.url(), bookmarked);
  await click(page, '返回项目画布');
  const pane = page.locator('.file-pane:visible');
  await pane.getByRole('button', { name: '未分组', exact: true }).click();
  await heading(page, '未分组');
  await page.locator('.account-bar .lead-badge', { hasText: '项目管理员' }).waitFor();
  assert.equal(await page.locator('.account-bar .admin-badge').count(), 0);
  await boardRowsForDocument(page, docs[0])
    .first()
    .locator('.canvas-board-link')
    .getByTitle('创建人 · 林舟', { exact: true })
    .waitFor();
  async function group(name) {
    await click(page, '新建分组');
    const popup = page.getByRole('dialog', { name: '新建分组' });
    const anchor = await pane.getByRole('button', { name: '新建分组', exact: true }).boundingBox();
    const bounds = await popup.boundingBox();
    const railBounds = await pane.boundingBox();
    assert.ok(
      Math.abs(bounds.x - railBounds.x - railBounds.width - 8) < 2 &&
        Math.abs(bounds.y - anchor.y) < 2,
      JSON.stringify({ bounds, anchor })
    );
    assert.ok(
      await page.getByLabel('分组名称').evaluate((node) => node === document.activeElement)
    );
    await page.getByLabel('分组名称').fill(name);
    await click(page, '保存分组');
    await page.getByRole('dialog', { name: '新建分组' }).waitFor({ state: 'hidden' });
    await pane.getByRole('button', { name: '管理分组 ' + name, exact: true }).waitFor();
  }
  async function moveDocument(name, targetGroup) {
    const doc = documents.get(name);
    const group = pane.getByRole('button', { name: targetGroup, exact: true });
    const groupId = Number(await group.getAttribute('data-canvas-group'));
    assert.ok(groupId > 0);
    const response = await ctx.request.patch(`/api/projects/${ids[0]}/documents/${doc.id}/group`, {
      data: { groupId }
    });
    assert.ok(response.ok(), await response.text());
    const rows = boardRowsForDocument(pane, name).and(
      pane.locator(`.canvas-board-row[data-action-group="${groupId}"]`)
    );
    await rows.nth(doc.boards.length - 1).waitFor();
    assert.equal(await rows.count(), doc.boards.length);
  }
  await group('主线界面');
  await group('地图与导航');
  const groupTrigger = pane.getByRole('button', { name: '管理分组 地图与导航' });
  const firstOpen = await groupTrigger.evaluate(async (trigger) => {
    const menu = trigger.popoverTargetElement;
    trigger.click();
    const visibleAtOrigin = () => {
      const rect = menu.getBoundingClientRect();
      return getComputedStyle(menu).visibility === 'visible' && rect.x < 2 && rect.y < 2;
    };
    const flashed = visibleAtOrigin();
    await new Promise(requestAnimationFrame);
    return {
      flashed,
      top: menu.getBoundingClientRect().top,
      anchorBottom: trigger.getBoundingClientRect().bottom
    };
  });
  assert.equal(firstOpen.flashed, false);
  assert.ok(Math.abs(firstOpen.top - firstOpen.anchorBottom - 6) <= 1);
  await click(page, '新建子分组');
  await page.getByLabel('分组名称').fill('图标');
  await click(page, '保存分组');
  const nested = pane.locator('.nested-groups');
  await nested.getByRole('button', { name: '管理分组 图标' }).waitFor();
  await nested.getByRole('button', { name: '图标，0 个文件' }).click();
  await moveDocument(extra[1], '图标');
  await boardRowsForDocument(nested, extra[1]).first().waitFor();
  const parentToggle = pane.getByRole('button', { name: '地图与导航，1 个文件', exact: true });
  await nested.getByRole('button', { name: '图标，1 个文件', exact: true }).waitFor();
  await parentToggle.click();
  assert.equal(await parentToggle.locator('small').innerText(), '1');
  await parentToggle.click();
  await moveDocument(docs[0], '地图与导航');
  await boardRowsForDocument(pane, docs[0])
    .and(pane.locator('.file-group > .nested-groups + .canvas-board-row'))
    .waitFor();
  await click(page, '管理分组 图标');
  await click(page, '删除分组');
  await click(page, '确认删除分组');
  await nested.waitFor({ state: 'detached' });
  await pane.getByRole('button', { name: '地图与导航，1 个文件', exact: true }).waitFor();
  await pane.getByRole('button', { name: '主线界面，0 个文件' }).click();
  await moveDocument(docs[0], '主线界面');
  await moveDocument(extra[0], '主线界面');
  await moveDocument(extra[1], '地图与导航');
  await post(admin, `/projects/${ids[0]}/groups`, { data: { name: '管理员目录' } });
  await page.reload();
  await pane.getByRole('button', { name: '主线界面，2 个文件' }).click();
  await pane.getByRole('button', { name: '管理分组 管理员目录' }).waitFor();
  await click(page, '管理分组 管理员目录');
  assert.equal(await page.getByRole('button', { name: '新建子分组' }).count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await pane.locator('.group-creator').filter({ hasText: '林舟' }).count(), 2);
  await click(page, '排序与筛选');
  await page.getByLabel(/^创建人/).selectOption({ label: '林舟' });
  await page.getByLabel('文件排序').selectOption('updated');
  await click(page, '应用');
  await pane.getByRole('button', { name: '管理分组 管理员目录' }).waitFor({ state: 'hidden' });
  const mainGroup = pane
    .locator('.file-group')
    .filter({ has: page.getByRole('button', { name: '管理分组 主线界面' }) });
  async function assertFileOrder(expected) {
    await page.waitForFunction(
      (first) =>
        [...document.querySelectorAll('.file-group')]
          .find((g) => g.querySelector('.group-name')?.textContent === '主线界面')
          ?.querySelector('.canvas-board-link')
          ?.title.includes(first),
      expected[0]
    );
    const labels = await mainGroup
      .locator('.canvas-board-link')
      .evaluateAll((rows) => rows.map((button) => button.title));
    assert.deepEqual(
      [...new Set(labels.map((label) => expected.find((name) => label.includes(name))))],
      expected
    );
  }
  await assertFileOrder([extra[0], docs[0]]);
  await click(page, '排序与筛选');
  await page.getByLabel(/^创建人/).selectOption('');
  await page.getByLabel('文件排序').selectOption('name');
  await click(page, '应用');
  await assertFileOrder([docs[0], extra[0]]);
  const groupToggle = page.getByRole('button', { name: '主线界面，2 个文件' });
  await groupToggle.click();
  async function fileSearch(text) {
    await click(page, '搜索文件或分组');
    await page.getByLabel('搜索当前项目文件或分组').fill(text);
    await click(page, '搜索');
  }
  await fileSearch('主线');
  await boardRowsForDocument(page, extra[0]).first().waitFor();
  await pane.getByRole('button', { name: '管理分组 地图与导航' }).waitFor({ state: 'hidden' });
  await fileSearch('未分组');
  await pane.getByRole('button', { name: '未分组，0 个文件' }).waitFor();
  await fileSearch('营地');
  await boardRowsForDocument(page, docs[0]).first().waitFor();
  await fileSearch('未命中');
  await pane.getByText('没有匹配的文件').waitFor();
  await heading(page, '全部画板');
  await click(page, '清空搜索');
  await groupToggle.waitFor();
  assert.equal(await groupToggle.getAttribute('aria-expanded'), 'false');
  await pane.getByRole('button', { name: '主线界面', exact: true }).click();
  await page
    .locator('.doc-artboard img')
    .first()
    .evaluate((img) => img.decode());
  await shot(page, 'desktop-files');
  await page.setViewportSize({ width: 360, height: 800 });
  const trigger = page.locator('.file-drawer-trigger');
  await shot(page, 'narrow-workspace');
  await trigger.click();
  await shot(page, 'narrow-files');
  await click(page, '新建分组');
  const mobilePopup = await page.getByRole('dialog', { name: '新建分组' }).boundingBox();
  const mobileAnchor = await pane
    .getByRole('button', { name: '新建分组', exact: true })
    .boundingBox();
  assert.ok(Math.abs(mobilePopup.y - mobileAnchor.y - mobileAnchor.height - 8) < 2);
  assert.ok(mobilePopup.x >= 0 && mobilePopup.x + mobilePopup.width <= 360);
  await click(page, '取消');
  await page.keyboard.press('Escape');
  assert.ok(await trigger.evaluate((n) => n === document.activeElement));
  await trigger.click();
  const mobileBoard = documents.get(extra[0]).boards[0];
  const mobileRow = pane.locator(`.canvas-board-row:has([data-board-id="${mobileBoard.id}"])`);
  await mobileRow.getByRole('button', { name: /的更多操作$/ }).click();
  await mobileRow.getByRole('button', { name: '定位画板', exact: true }).click();
  await page.locator('.file-drawer').waitFor({ state: 'hidden' });
  await openCanvasBoard(page, mobileBoard.id);
  await click(page, '返回项目画布');
  await trigger.click();
  await click(page, '管理分组 主线界面');
  await click(page, '重命名分组');
  await page.getByLabel('分组名称').fill('地图与导航');
  await click(page, '保存分组');
  await page.locator('#dialog .error').filter({ hasText: /./ }).waitFor();
  await page.getByLabel('分组名称').fill('营地交互');
  await click(page, '保存分组');
  await click(page, '管理分组 营地交互');
  await click(page, '删除分组');
  await click(page, '确认删除分组');
  await pane.getByRole('button', { name: '未分组，2 个文件' }).waitFor();
  await page.keyboard.press('Escape');
  await page.reload();
  await trigger.click();
  await pane.getByRole('button', { name: '未分组，2 个文件' }).waitFor();
  assert.equal(await pane.getByRole('button', { name: '管理分组 营地交互' }).count(), 0);
  await page.keyboard.press('Escape');
  await rootPage.goto('/');
  await heading(rootPage, '项目库');
  await rootPage.getByRole('button', { name: '新建项目' }).waitFor();
  await click(rootPage, '设置');
  await heading(rootPage, '成员管理');
  const account = rootPage
    .locator('.account-card')
    .filter({ has: rootPage.getByText('林舟', { exact: true }) });
  assert.equal(await account.locator('.account-project:visible').count(), 0);
  await account.locator('summary').click();
  await account
    .locator('.account-project')
    .filter({ hasText: labels[0] })
    .locator('.account-project-label')
    .filter({ hasText: labels[0] })
    .getByText('项目管理员', { exact: true })
    .waitFor();
  assert.equal(await account.getByLabel(`林舟 在 ${labels[0]} 的权限`).inputValue(), 'designer');
  await rootPage.getByText('未加入项目', { exact: true }).waitFor();
  const permission = account.getByLabel(`林舟 在 ${labels[1]} 的权限`);
  const editedProject = account
    .locator('.account-project')
    .filter({ has: rootPage.getByText(labels[1], { exact: true }) });
  await permission.selectOption('developer');
  await editedProject
    .locator('option:checked')
    .filter({ hasText: '研发' })
    .waitFor({ state: 'attached' });
  assert.equal((await (await ctx.request.get(`/api/projects/${ids[1]}`)).json()).role, 'developer');
  await permission.selectOption('viewer');
  await editedProject
    .locator('option:checked')
    .filter({ hasText: '访客' })
    .waitFor({ state: 'attached' });
  for (const [size, width, height] of [
    ['desktop', 1440, 900],
    ['narrow', 360, 800]
  ]) {
    await rootPage.setViewportSize({ width, height });
    await shot(rootPage, size + '-members');
    const guide = rootPage.getByText('角色权限表', { exact: true });
    const table = rootPage.getByRole('table', { name: '角色权限表' });
    assert.equal(await table.isVisible(), false);
    await guide.click();
    assert.deepEqual(await table.getByRole('rowheader').allTextContents(), [
      '工作台管理员',
      '项目管理员',
      '美术',
      '研发',
      '访客（游客）'
    ]);
    const developer = table
      .getByRole('row')
      .filter({ has: rootPage.getByRole('rowheader', { name: '研发' }) });
    assert.match(await developer.textContent(), /草稿和已发布画板/);
    assert.match(await developer.textContent(), /已发布版本的切图、切图包和 Unity 布局/);
    await developer.scrollIntoViewIfNeeded();
    await shot(rootPage, size + '-role-guide');
    await guide.press('Enter');
    await table.waitFor({ state: 'hidden' });
  }
  await click(rootPage, '邀请注册工作台');
  const pending = Promise.withResolvers();
  await rootPage.route(
    '**/api/workspace-invites',
    async (route) => {
      await pending.promise;
      await route.abort();
    },
    { times: 1 }
  );
  await click(rootPage, '生成注册链接');
  await rootPage.getByRole('button', { name: '生成中…' }).waitFor();
  pending.resolve();
  await rootPage.locator('#dialog .error').filter({ hasText: /./ }).waitFor();
  await click(rootPage, '生成注册链接');
  const link = await rootPage.getByLabel('邀请链接').inputValue();
  await admin.grantPermissions(['clipboard-read', 'clipboard-write']);
  // Simulate a denied clipboard write, then retry against the real browser clipboard.
  await rootPage.evaluate(() =>
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async () => {
        throw new Error('denied');
      },
      configurable: true
    })
  );
  await click(rootPage, '复制链接');
  await rootPage.getByText('复制失败，请手动复制已选中的链接。').waitFor();
  assert.ok(
    await rootPage
      .getByLabel('邀请链接')
      .evaluate((box) => box.selectionEnd - box.selectionStart === box.value.length)
  );
  await rootPage.evaluate(() => delete navigator.clipboard.writeText);
  await click(rootPage, '复制链接');
  await rootPage.getByRole('button', { name: '已复制' }).waitFor();
  assert.equal(await rootPage.evaluate(() => navigator.clipboard.readText()), link);
  await click(rootPage, '关闭');
  assert.equal(await rootPage.evaluate(() => document.activeElement.textContent), '邀请注册工作台');
  // A library long enough to scroll should restore the card as well as its viewport position.
  for (let n = 1; n <= 12; n++) await post(admin, '/projects', { data: { name: '归档项目 ' + n } });
  await rootPage.goto('/');
  await heading(rootPage, '项目库');
  const archived = rootPage.getByRole('button', { name: '归档项目 12', exact: true });
  await archived.scrollIntoViewIfNeeded();
  const scrollBefore = await rootPage.evaluate(() => scrollY);
  assert.ok(scrollBefore > 0);
  await archived.dblclick();
  await heading(rootPage, '项目还没有可查看的交付');
  await click(rootPage, '返回项目库');
  assert.ok(await archived.evaluate((node) => node === document.activeElement));
  assert.ok(Math.abs((await rootPage.evaluate(() => scrollY)) - scrollBefore) < 2);
  // An already open tab from the previous release only stored the focused project.
  await rootPage.evaluate(() => {
    const state = history.state;
    delete state.library.selected;
    history.replaceState(state, '');
  });
  await rootPage.reload();
  await heading(rootPage, '归档项目 12');
  assert.equal(await archived.getAttribute('aria-pressed'), 'true');
  assert.ok(await archived.evaluate((node) => node === document.activeElement));
  await page.setViewportSize({ width: 1440, height: 900 });
  await click(page, '返回项目库');
  for (const endpoint of [
    `/api/projects/${ids[1]}/documents?canvas=1`,
    `/api/projects/${ids[1]}/groups`
  ]) {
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
    await page.getByRole('button', { name: labels[1], exact: true }).dblclick();
    await arrived.promise;
    await click(page, '返回项目库');
    await page.getByRole('button', { name: labels[2], exact: true }).dblclick();
    await heading(page, '全部画板');
    const finished = page.waitForEvent('requestfinished', (r) => r.url().endsWith(endpoint));
    resume.resolve();
    await finished;
    await heading(page, '全部画板');
    await click(page, '返回项目库');
  }
  await page.goto('/?project=' + ids[3]);
  await heading(page, '项目库');
  assert.equal(new URL(page.url()).searchParams.has('project'), false);
  await page.goto('/?project=' + ids[1]);
  await heading(page, '全部画板');
  assert.equal(await page.getByRole('button', { name: '新建分组' }).count(), 0);
  await page.reload();
  await click(page, '设置');
  await heading(page, '成员管理');
  await page.getByText('角色权限表', { exact: true }).click();
  await page.getByRole('rowheader', { name: '项目管理员' }).waitFor();
  await page.getByLabel('管理项目').click();
  assert.deepEqual(await page.locator('.managed-project-options button').allTextContents(), [
    labels[0]
  ]);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.account-card').count(), 0);
  assert.equal(await page.getByRole('button', { name: '邀请注册工作台' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '任命项目管理员' }).count(), 0);
  await click(page, '邀请成员');
  await click(page, '生成邀请链接');
  await page.getByLabel('邀请链接').waitFor();
  await click(page, '关闭');
  assert.equal((await ctx.request.get('/api/settings/members')).status(), 403);
  assert.equal((await ctx.request.get(`/api/projects/${ids[1]}/members`)).status(), 403);
  await click(page, '项目库');
  for (const id of ids.slice(0, 3))
    assert.ok((await admin.request.delete(`/api/projects/${id}/members/${member.id}`)).ok());
  await heading(page, '暂无可访问的项目');
  assert.equal(await choices.count(), 0);
  await verifyProjectLabel(rootPage, ids[0], labels[0], extra[1]);
  await verifyProjectLabel(rootPage, ids[1], labels[1], docs[1]);
  const { token } = await post(admin, `/projects/${ids[1]}/invites`, { data: { role: 'viewer' } });
  await post(zero, `/invites/${token}/accept`, { data: {} });
  const singlePage = await zero.newPage();
  singlePage.on('pageerror', (e) => errors.push(e.message));
  await verifyProjectLabel(singlePage, ids[1], names[1], docs[1], true);
  await singlePage.goto('/?project=' + ids[0]);
  await heading(singlePage, '项目库');
  assert.equal(new URL(singlePage.url()).searchParams.has('project'), false);
  assert.deepEqual(await singlePage.locator('.project-choice').allTextContents(), [names[1]]);
  await rootPage.goto('/?settings=members');
  await account.locator('summary').click();
  await click(account, '移出工作台');
  await click(rootPage, '取消');
  assert.ok((await ctx.request.get('/api/projects')).ok());
  await click(account, '移出工作台');
  await click(rootPage, '确认移除');
  await account.waitFor({ state: 'detached' });
  assert.equal((await ctx.request.get('/api/projects')).status(), 401);
  await rootPage.setViewportSize({ width: 1440, height: 900 });
  await rootPage.goto('/?project=' + ids[0]);
  await openCanvasBoard(rootPage, documents.get(extra[1]).boards[0].id);
  await openReviewPanel(rootPage, '源稿与素材');
  await rootPage.getByText('文件创建人 · 林舟（已移除）', { exact: true }).waitFor();
  for (const name of ['Aria', 'Ava', 'Orion', 'River']) {
    const registration = await browser.newContext({ baseURL: server.url });
    const { token } = await post(admin, `/projects/${ids[3]}/invites`, {
      data: { role: 'designer' }
    });
    await post(registration, `/invites/${token}/accept`, { data: { name, password } });
    await registration.close();
  }
  await rootPage.goto('/?project=' + ids[3]);
  const team = rootPage.getByRole('button', { name: '查看项目成员，共 5 人' });
  await team.getByText('…', { exact: true }).waitFor();
  await team.click();
  const people = rootPage.locator('.people-list .person-line:visible');
  assert.equal(await people.first().locator('strong').textContent(), '沈青');
  const findPerson = rootPage.getByRole('searchbox', { name: '搜索成员姓名' });
  await findPerson.fill('  ori  ');
  assert.deepEqual(await people.locator('strong').allTextContents(), ['Orion']);
  await people.getByRole('checkbox').check();
  await findPerson.fill('xyz');
  await rootPage.getByText('没有匹配的成员').waitFor();
  await click(rootPage, '保存项目管理员');
  await rootPage.getByRole('dialog').waitFor({ state: 'hidden' });
  await rootPage.reload();
  await team.click();
  assert.deepEqual(await people.locator('strong').allTextContents(), [
    '沈青',
    'Orion',
    'Aria',
    'Ava',
    'River'
  ]);
  assert.equal(await people.locator('.lead-badge').count(), 1);
  await click(rootPage, '关闭');
  await rootPage.setViewportSize({ width: 1440, height: 900 });
  await rootPage.goto('/');
  const pick = rootPage.locator(`.project-choice[data-project="${ids[3]}"]`);
  await pick.click();
  const managers = rootPage
    .locator('.detail-role')
    .filter({ has: rootPage.getByText('管理员', { exact: true }) });
  assert.deepEqual(await managers.locator('.detail-person').allTextContents(), [
    '沈沈青',
    'OOrion'
  ]);
  const otherCard = rootPage.locator(`.project-choice:not([data-project="${ids[3]}"])`).first();
  await otherCard.hover();
  assert.equal(await rootPage.locator('.details-project').textContent(), names[3]);
  assert.equal(new URL(rootPage.url()).searchParams.has('project'), false);
  const bounds = () =>
    rootPage.locator('.library-card').evaluateAll((cards) =>
      cards.map((card) => {
        const { x, y, width, height } = card.getBoundingClientRect();
        return { x, y, width, height };
      })
    );
  const beforeRoster = await bounds();
  assert.ok(beforeRoster.length >= 6);
  for (let i = 0; i < 3; i++) {
    const top = beforeRoster[i],
      below = beforeRoster[i + 3];
    assert.equal(top.x, below.x);
    assert.equal(top.width, below.width);
    assert.equal(top.height, below.height);
    assert.ok(top.y + top.height < below.y);
  }
  await click(rootPage, '查看全部 4 位美术成员');
  const roster = rootPage.getByRole('dialog', { name: '美术成员' });
  await roster.getByText('River', { exact: true }).waitFor();
  await rootPage.locator(`.library-card:not([data-id="${ids[3]}"])`).first().hover();
  await roster.getByRole('searchbox').fill('ori');
  assert.deepEqual(await roster.locator('.detail-person > :last-child').allTextContents(), [
    'Orion'
  ]);
  assert.deepEqual(await bounds(), beforeRoster);
  await roster.getByRole('searchbox').fill('');
  await shot(rootPage, 'desktop-role-roster');
  await rootPage.keyboard.press('Escape');
  await roster.waitFor({ state: 'hidden' });
  const stats = rootPage.locator('.detail-stats');
  await stats.locator('dd').first().filter({ hasText: /^\d/ }).waitFor();
  const firstStats = await stats.locator('dd').allTextContents();
  const grid = await stats.locator('dl').elementHandle();
  await otherCard.click();
  assert.equal(
    await rootPage.locator('.details-project').textContent(),
    await otherCard.textContent()
  );
  assert.ok(await grid.evaluate((node) => node.isConnected));
  assert.deepEqual(
    await pick.evaluate((node) => {
      node.click();
      return Array.from(document.querySelectorAll('.detail-stats dd'), (cell) => cell.textContent);
    }),
    firstStats
  );
  await pick.dblclick();
  await rootPage.waitForURL((url) => url.searchParams.get('project') === String(ids[3]));
  assert.deepEqual(errors, []);
  console.log(`项目库、成员与文件验收 ${server.url} ${dir}`);
});
