import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { readDesignScale } from '../server/imports/design-scale.js';
import { service } from './service.js';

async function browserPage(t) {
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  return browser.newPage({ viewport: { width: 380, height: 632 } });
}

test('PS 2023 安装包匿名测试连接，XHR 和 fetch 切换仅重试读请求', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-connection-'));
  const studio = service(dir);
  await studio.start();
  t.after(async () => {
    await studio.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const account = { name: '美术测试', password: randomUUID() };
  const setup = await fetch(studio.url + '/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(account)
  });
  assert.ok(setup.ok);
  const page = await browserPage(t);
  const pkg = unzipSync(await fs.readFile('public/photoshop/GameUI-Delivery.ccx'));
  const html = strFromU8(pkg['index.html']).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  const requests = [];
  let block = 'fetch';
  await page.route(studio.url + '/**', (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    if (!path.startsWith('/api/')) return route.fulfill({ status: 404 });
    const kind = req.resourceType();
    requests.push(`${kind} ${req.method()} ${path}`);
    if (block === kind || block === 'both') return route.abort('connectionfailed');
    return route.continue();
  });
  await page.goto(studio.url);
  await page.addStyleTag({ content: strFromU8(pkg['panel.css']) });
  await page.evaluate(() => {
    window.module = { exports: {} };
    const secureStorage = { async getItem() {}, async setItem() {}, async removeItem() {} };
    window.require = (name) => {
      if (name === 'uxp') return { host: { version: '24.0.0' }, storage: { secureStorage } };
      if (name === './workspace-watch.js') return () => () => {};
      return { app: { documents: [] } };
    };
  });
  await page.addScriptTag({ content: strFromU8(pkg['workbench.js']) });
  await page.locator('#server').fill(new URL(studio.url).host);
  await page.locator('#account').fill(account.name);
  await page.locator('#password').fill(account.password);
  const status = page.locator('#status');
  await page.locator('#test-connection').click();
  await status.filter({ hasText: /已连接.*XHR/ }).waitFor();
  assert.deepEqual(requests.splice(0), ['xhr GET /api/session']);
  block = 'both';
  await page.locator('#login').click();
  await status.filter({ hasText: /PS 24.*无法连接.*XHR.*fetch/ }).waitFor();
  assert.deepEqual(requests.splice(0), ['xhr GET /api/session', 'fetch GET /api/session']);
  block = 'xhr';
  await page.locator('#password').fill('错误密码');
  await page.locator('#login').click();
  await status.filter({ hasText: '账号或密码有误' }).waitFor();
  assert.deepEqual(requests.splice(0), [
    'xhr GET /api/session',
    'fetch GET /api/session',
    'fetch POST /api/photoshop/login'
  ]);
  block = 'fetch';
  await page.locator('#password').fill(account.password);
  await page.locator('#login').click();
  await page.locator('#delivery').waitFor();
  await status.filter({ hasText: '当前账号没有可上传的项目' }).waitFor();
  assert.deepEqual(requests, [
    'xhr GET /api/session',
    'xhr POST /api/photoshop/login',
    'xhr GET /api/session',
    'xhr GET /api/projects'
  ]);
});

test('面板的新建、搜索和选择分开生效，工作台删除的分组在打开、停留、确认和上传时同步', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gameui-picker-'));
  const studio = service(dir);
  await studio.start();
  t.after(async () => {
    await studio.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const page = await browserPage(t);
  const account = { name: '测试', password: randomUUID() };
  const api = studio.url + '/api';
  assert.ok((await page.request.post(api + '/setup', { data: account })).ok());
  const login = await page.request.post(api + '/photoshop/login', { data: account });
  const { token } = await login.json();
  assert.ok((await page.request.post(api + '/projects', { data: { name: '原项目' } })).ok());
  const html = await fs.readFile('photoshop-panel/index.html', 'utf8');
  let dropNextWatch;
  await page.route(studio.url + '/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/changes' && dropNextWatch) {
      const notify = dropNextWatch;
      dropNextWatch = undefined;
      await route.abort('connectionreset');
      notify();
      return;
    }
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
      });
    if (pathname === '/panel.css' || pathname.startsWith('/icons/'))
      return route.fulfill({ path: `photoshop-panel${pathname}` });
    return route.continue();
  });
  await page.goto(studio.url);
  await page.addScriptTag({ path: 'public/shared/workspace-watch.js' });
  await page.evaluate((token) => {
    const server = location.origin;
    localStorage.setItem('server', server);
    const session = new TextEncoder().encode(JSON.stringify({ server, token }));
    const doc = { id: 1, name: '测试文档' };
    window.module = { exports: {} };
    window.require = (name) =>
      name === './workspace-watch.js'
        ? window.watchGameUIWorkspace
        : name === 'uxp'
          ? { storage: { secureStorage: { getItem: async () => session } } }
          : { app: { documents: [doc], activeDocument: doc } };
  }, token);
  await page.addScriptTag({ path: 'photoshop-panel/workbench.js' });
  const field = page.locator('#create-name');
  const option = page.getByRole('option', { name: '新项目' });
  await page.getByText('原项目', { exact: true }).click();
  await page.locator('#picker-add').click();
  assert.equal(
    await field.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(255, 255, 255)'
  );
  await field.fill('新项目');
  await field.press('Enter');
  await option.waitFor();
  await page.locator('#picker-cancel').click();
  assert.equal(await page.locator('#project-label').innerText(), '原项目');
  await page.locator('#project').click();
  await page.locator('#picker-search-toggle').click();
  await page.locator('#picker-search').fill('无此项目');
  assert.equal(await page.locator('#picker-empty').isVisible(), true);
  await page.locator('#picker-search').fill('新项目');
  await option.click();
  await page.locator('#picker-confirm').click();
  await page.locator('#destination-page').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#project-label').innerText(), '新项目');
  await page.locator('#folder-toggle').click();
  await page.getByRole('option', { name: '未分组' }).waitFor();
  assert.equal(
    await page.getByRole('option', { name: '未分组' }).getAttribute('aria-selected'),
    'true'
  );
  await page.locator('#picker-add').click();
  await field.fill('图标');
  await page.locator('#create-confirm').click();
  await page.getByRole('option', { name: '图标' }).waitFor();
  await page.locator('#picker-confirm').click();
  await page.locator('#destination-page').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#folder-label').innerText(), '图标');

  const projects = await (await page.request.get(api + '/projects')).json();
  const groups = `${api}/projects/${projects.find((p) => p.name === '新项目').id}/groups`;
  const [icon] = await (await page.request.get(groups)).json();
  const remove = async (id) => assert.ok((await page.request.delete(groups + '/' + id)).ok());
  const add = async (name) => (await page.request.post(groups, { data: { name } })).json();
  const draft = await add('Test2');
  await remove(icon.id);
  await page.locator('#folder-toggle').click();
  const optionFor = (name) => page.getByRole('option', { name, exact: true });
  await optionFor('Test2').click();
  assert.equal(await optionFor('图标').count(), 0);
  assert.equal(await page.locator('#folder-label').textContent(), '未分组');
  await page.locator('#picker-search-toggle').click();
  await page.locator('#picker-search').fill('Test');
  const disconnected = new Promise((resolve) => {
    dropNextWatch = resolve;
  });
  const next = await add('Test3');
  await disconnected;
  await remove(draft.id);
  await optionFor('Test3').waitFor({ timeout: 12000 });
  await optionFor('Test2').waitFor({ state: 'detached', timeout: 12000 });
  assert.equal(await page.locator('#picker-search').inputValue(), 'Test');
  await optionFor('Test3').click();
  await remove(next.id);
  await page.locator('#picker-confirm').click();
  await optionFor('Test3').waitFor({ state: 'detached' });
  await page.locator('#destination-page').waitFor({ state: 'visible' });
  await page.locator('#picker-cancel').click();
  const last = await add('上传目标');
  await page.locator('#folder-toggle').click();
  await optionFor('上传目标').click();
  await page.locator('#picker-confirm').click();
  await page.locator('#destination-page').waitFor({ state: 'hidden' });
  await remove(last.id);
  await page.waitForFunction(
    () => document.getElementById('folder-label').textContent === '未分组'
  );
  await assert.rejects(
    page.evaluate(() => window.module.exports.target('首页')),
    /上传位置已变更/
  );
  assert.equal(await page.locator('#folder-label').textContent(), '未分组');
});

test('PS 删除核对框展示缩略图与曾用名，并按勾选的同名画板返回 ID', async (t) => {
  const page = await browserPage(t);
  await page.addStyleTag({ path: 'photoshop-panel/panel.css' });
  await page.evaluate(() => {
    window.module = { exports: {} };
    HTMLDialogElement.prototype.uxpShowModal = function () {
      this.showModal();
      return new Promise((resolve) => this.addEventListener('close', resolve, { once: true }));
    };
  });
  await page.addScriptTag({ path: 'photoshop-panel/board-removals.js' });
  const open = () =>
    page.evaluate(() => {
      window.selection = window.module.exports.chooseRemovals('设计.psd', [
        {
          asset: 19,
          names: ['S', 'A'],
          layerKey: '22',
          thumbnail:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
        },
        { asset: 24, names: ['A'], layerKey: '31' }
      ]);
    });
  await open();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.locator('img').count(), 1);
  await dialog.getByRole('button', { name: '全部保留' }).click();
  assert.deepEqual(await page.evaluate(() => window.selection), []);
  await open();
  await dialog.getByRole('checkbox', { name: /PS 图层 #31/ }).click();
  assert.equal(
    await dialog.getByRole('checkbox', { name: /S → A/ }).getAttribute('aria-checked'),
    'true'
  );
  await dialog.getByRole('button', { name: '移除选中的 1 张' }).click();
  assert.deepEqual(await page.evaluate(() => window.selection), [19]);
});

test('PS 2023 无 ResizeObserver 和指针捕获时仍可滚动选择画板并上传', async (t) => {
  const page = await browserPage(t);
  const html = await fs.readFile('photoshop-panel/index.html', 'utf8');
  await page.setContent(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ''));
  await page.addStyleTag({ path: 'photoshop-panel/panel.css' });
  await page.evaluate(() => {
    window.module = { exports: {} };
    window.ResizeObserver = undefined;
    document.getElementById('board-scrollbar').setPointerCapture = undefined;
    document.getElementById('connection').style.display = 'none';
    document.getElementById('delivery').style.display = 'flex';
  });
  await page.addScriptTag({ path: 'photoshop-panel/upload-options.js' });
  await page.evaluate(() => {
    const artboards = Array.from({ length: 24 }, (_, id) => ({ id: id + 1, name: `板${id + 1}` }));
    const doc = { id: 10, artboards };
    window.cleanup = window.module.exports.installUploadOptions({
      app: { documents: [doc], activeDocument: doc },
      canUpload: () => true,
      onUpload: (options) => {
        window.uploaded = options.boardIds;
      }
    });
  });
  const list = page.locator('#board-list');
  assert.equal(await list.evaluate((el) => getComputedStyle(el).right), '0px');
  assert.equal(await page.locator('#board-scrollbar').isVisible(), false);
  await list.getByRole('checkbox', { name: '板24' }).click();
  assert.ok((await list.evaluate((el) => el.scrollTop)) > 0);
  await page.locator('#board-upload').click();
  assert.deepEqual(await page.evaluate(() => window.uploaded), [24]);
  await page.evaluate(() => window.cleanup());
});

test('面板从 PS 画板 ID 构造上传选项，无画板文档使用完整范围', async (t) => {
  const page = await browserPage(t);
  // Exercise the real panel markup and module with host-owned Photoshop objects replaced.
  const html = await fs.readFile('photoshop-panel/index.html', 'utf8');
  await page.setContent(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ''));
  await page.addStyleTag({ path: 'photoshop-panel/panel.css' });
  await page.evaluate(() => {
    window.module = { exports: {} };
    const boards = {
      id: 40,
      name: '游戏.psd',
      artboards: [21, 32, 10].map((id) => ({ id, name: `画板 ${id}` }))
    };
    const canvas = { id: 75, name: '封面.psd', artboards: [] };
    window.app = { documents: [boards, canvas], activeDocument: boards };
    window.requests = [];
    document.getElementById('delivery').style.display = 'flex';
  });
  await page.addScriptTag({ path: 'photoshop-panel/upload-options.js' });
  await page.evaluate(() => {
    window.module.exports.installUploadOptions({
      app,
      canUpload: () => true,
      action: {
        addNotificationListener(events, notify) {
          window.selectionEvent = (name) => {
            if (events.includes(name)) notify(name);
          };
        }
      },
      onUpload(request) {
        if (request.scope === 'selected')
          window.module.exports.resolveUploadBoards(app.activeDocument, request);
        requests.push(request);
      }
    });
  });
  const all = page.locator('#scope-all');
  const chosen = page.locator('#scope-selected');
  const boxes = page.locator('#board-list [role="checkbox"]');
  const upload = page.locator('#board-upload');
  await page.locator('#connection').evaluate((el) => {
    el.style.display = 'none';
  });
  assert.equal(await boxes.count(), 3);
  await upload.click();
  assert.deepEqual(
    await page.evaluate(() => {
      const upload = requests.pop();
      return [upload.completeInventory, upload.boardIds];
    }),
    [true, [21, 32, 10]]
  );
  await boxes.first().click();
  await boxes.last().click();
  await page.locator('#platform').click();
  await page.locator('#scale-menu').getByRole('button', { name: 'iOS', exact: true }).click();
  await page.locator('#factor').click();
  await page.locator('#scale-menu').getByRole('button', { name: '@2x' }).click();
  await upload.click();
  assert.deepEqual(await page.evaluate(() => requests.pop()), {
    scope: 'selected',
    documentId: 40,
    boardIds: [21, 10],
    markedOnly: true,
    designScale: { platform: 'ios', factor: 2 }
  });
  await page.evaluate(() => {
    app.activeDocument.activeLayers = [{ id: 202, parent: app.activeDocument.artboards[1] }];
  });
  await chosen.click();
  assert.deepEqual(await boxes.allTextContents(), ['画板 32']);
  await upload.click();
  assert.deepEqual(await page.evaluate(() => requests.pop().boardIds), [32]);
  await page.evaluate(() => {
    app.activeDocument.activeLayers = app.activeDocument.artboards.slice(0, 2);
    selectionEvent('select');
  });
  await page.waitForFunction(
    () => document.querySelector('#selected-count').textContent.trim() === '(2)',
    null,
    { timeout: 500 }
  );
  assert.deepEqual(await boxes.allTextContents(), ['画板 21', '画板 32']);
  await page.evaluate(() => {
    app.activeDocument.activeLayers = [app.activeDocument.artboards[1]];
    selectionEvent('select');
  });
  await page.waitForFunction(
    () => document.querySelector('#selected-count').textContent.trim() === '(1)',
    null,
    { timeout: 500 }
  );
  await page.evaluate(() => {
    app.activeDocument = app.documents[1];
    document.getElementById('board-upload').onclick();
  });
  assert.equal(await page.evaluate(() => requests.length), 0);
  assert.match(await page.locator('#status').textContent(), /核对画板/);
  await all.click();
  assert.match(await boxes.first().textContent(), /整个文档.*封面/);
  for (const [platform, label, factors] of [
    ['web', 'Web', [1, 2]],
    ['ios', 'iOS', [1, 2, 3]],
    ['android', 'Android', [1, 1.5, 2, 3, 4]]
  ]) {
    await page.locator('#platform').click();
    await page.locator('#scale-menu').getByRole('button', { name: label, exact: true }).click();
    for (const factor of factors) {
      await page.locator('#factor').click();
      const label =
        platform === 'android'
          ? ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'][factors.indexOf(factor)]
          : `@${factor}x`;
      const option = page.locator('#scale-menu').getByRole('button', { name: label, exact: true });
      assert.match(await option.textContent(), /\d+ px 宽$/);
      await option.click();
      assert.equal(await page.locator('#factor-label').textContent(), label);
      await upload.click();
      assert.deepEqual(await page.evaluate(() => requests.pop()), {
        scope: 'full',
        documentId: 75,
        boardIds: [],
        completeInventory: true,
        markedOnly: true,
        designScale: readDesignScale({ platform, factor })
      });
    }
  }
  await page.evaluate(() => {
    app.activeDocument = app.documents[0];
  });
  await chosen.click();
  assert.equal(await page.locator('#factor-label').textContent(), '@2x');
  await page.evaluate(() => {
    app.activeDocument.artboards.splice(1, 1);
    document.getElementById('board-upload').onclick();
  });
  assert.equal(await page.evaluate(() => requests.length), 0);
  assert.equal(await upload.getAttribute('aria-disabled'), 'true');
  const scrollbar = page.getByRole('scrollbar', { name: '滚动画板列表' });
  assert.equal(await scrollbar.isVisible(), false);
  await page.evaluate(() => {
    app.activeDocument.artboards = Array.from({ length: 24 }, (_, i) => ({
      id: i + 1,
      name: `画板 ${i + 1}`
    }));
  });
  await all.click();
  await scrollbar.waitFor();
  const thumb = await scrollbar.locator('.board-thumb').boundingBox();
  const track = await scrollbar.boundingBox();
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + 2);
  await page.mouse.down();
  await page.mouse.move(thumb.x + thumb.width / 2, track.y + track.height - 1);
  await page.mouse.up();
  assert.equal(
    await scrollbar.getAttribute('aria-valuenow'),
    await scrollbar.getAttribute('aria-valuemax')
  );
  await scrollbar.press('Home');
  assert.equal(await page.locator('#board-list').evaluate((n) => n.scrollTop), 0);
  await page.locator('#board-list').hover();
  await page.mouse.wheel(0, 300);
  await page.waitForFunction(() => document.querySelector('#board-list').scrollTop > 0);
});

async function workbenchPage(t, items = []) {
  const page = await browserPage(t);
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.route('http://gameui.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: `<meta charset="utf-8">
          <link rel="stylesheet" href="/shared/base.css">
          <link rel="stylesheet" href="/boards/inspector.css">
          <main></main><button id="close" hidden></button>`
      });
    if (pathname === '/api/releases/1/comments') return route.fulfill({ json: [] });
    const asset = items.find((i) => pathname === `/api/releases/1/assets/${i.id}/preview`);
    if (asset) {
      const { width, height } = asset;
      const png = await sharp({ create: { width, height, channels: 3, background: '#558899' } })
        .png()
        .toBuffer();
      return route.fulfill({ contentType: 'image/png', body: png });
    }
    if (!/\.(js|css)$/.test(pathname)) return route.fulfill({ status: 404 });
    const file = new URL('../public' + pathname, import.meta.url);
    const contentType = pathname.endsWith('.css') ? 'text/css' : 'text/javascript';
    return route.fulfill({ contentType, body: await fs.readFile(file) });
  });
  await page.goto('http://gameui.test/');
  return page;
}

test('工作台画板、图层、文字和效果显示设计单位，PNG 画布仍使用源像素', async (t) => {
  const page = await workbenchPage(t);
  await page.evaluate(async () => {
    const { layerInspector } = await import('/boards/layer-inspector.js');
    const { sliceBoards } = await import('/assets/asset-info.js');
    const designScale = { platform: 'ios', factor: 2 };
    const slice = {
      kind: 'slice',
      key: '15',
      board: '4',
      name: '图标',
      width: 30,
      height: 20,
      boardWidth: 750,
      boardHeight: 1334,
      designScale
    };
    const [board] = sliceBoards([slice]);
    const layer = {
      layerId: 15,
      name: '标题',
      type: 'text',
      x: 15,
      y: 8,
      width: 30,
      height: 20,
      fontSize: 24,
      styleDetails: {
        dropShadow: {
          distance: { _unit: 'pixelsUnit', _value: 6 },
          opacity: { _unit: 'percentUnit', _value: 50 }
        }
      }
    };
    const inspector = layerInspector(
      board,
      [layer],
      () => {},
      undefined,
      () => slice
    );
    document.body.append(inspector.panel);
    inspector.show(0, slice);
  });
  const panel = page.locator('.layer-inspector');
  assert.match(await panel.innerText(), /375 × 667 pt · iOS 2x · 原图 750 × 1334 px/);
  assert.deepEqual(await panel.locator('.props dd').allTextContents(), [
    '7.5 pt',
    '4 pt',
    '15 pt',
    '10 pt'
  ]);
  assert.match(await panel.innerText(), /30 × 20 px · 中心点/);
  assert.match(await panel.innerText(), /12 pt/);
  await panel.getByText('投影', { exact: true }).click();
  await panel.locator('.effect-parameters').waitFor();
  assert.deepEqual(await panel.locator('.effect-parameters dd').allTextContents(), ['3 pt', '50%']);
});

const boardSize = { width: 240, height: 160 };
const pluginArchive = { kind: 'archive', id: 1, documentId: 'ps-fixture' };
const board = { kind: 'board', id: 2, key: '10', name: '操作栏', ...boardSize };
const marked = {
  kind: 'slice',
  id: 3,
  version: 31,
  key: '20',
  board: board.key,
  name: '背包',
  marked: true,
  mode: 'frame',
  x: 35,
  y: 25,
  width: 94,
  height: 60
};
const automatic = {
  kind: 'slice',
  id: 4,
  version: 41,
  key: '24',
  board: board.key,
  name: '自动素材',
  x: 5,
  y: 120,
  width: 20,
  height: 16
};
const group = {
  layerId: 20,
  name: marked.name,
  type: 'group',
  blendMode: 'multiply',
  x: 65,
  y: 45,
  width: 115,
  height: 70
};
// The child crosses the right edge of the marked slice, inside a much larger PS group.
const child = { layerId: 21, parentId: 20, name: '扣环', x: 80, y: 50, width: 65, height: 22 };
const plain = { layerId: 22, name: '装饰线', x: 185, y: 100, width: 30, height: 28 };
const pluginBoard = { ...board, inspectMarkedOnly: true, layers: [group, child, plain] };

async function openBoard(t, items) {
  const page = await workbenchPage(t, items);
  await page.evaluate(async (items) => {
    const { boardView } = await import('/boards/board.js');
    const { sliceBoards } = await import('/assets/asset-info.js');
    const boards = sliceBoards(items);
    boardView(document.querySelector('main'), { id: 1, items }, [], boards, boards[0], 1);
  }, items);
  const surface = page.locator('.surface');
  async function clickAt(x, y) {
    const bounds = await surface.boundingBox();
    await surface.click({
      position: {
        x: (x * bounds.width) / boardSize.width,
        y: (y * bounds.height) / boardSize.height
      }
    });
  }
  return { page, surface, clickAt };
}

const selectedNames = (page) =>
  page.locator('.layer-row[aria-pressed="true"] .layer-name').allTextContents();

async function assertNoSelection(page) {
  assert.equal(await page.locator('.selected-layer').count(), 0);
  assert.deepEqual(await selectedNames(page), []);
}

test('插件画板列出普通图层和标记切图，标记项采用导出框并保留 PS 属性', async (t) => {
  const unlinked = {
    ...marked,
    id: 5,
    key: '28',
    name: '徽章',
    mode: 'tight',
    x: 155,
    y: 5,
    width: 25,
    height: 20
  };
  const { page, surface, clickAt } = await openBoard(t, [
    pluginArchive,
    { ...pluginBoard, layers: [{ ...group, sliceKey: marked.key }, child, plain] },
    marked,
    unlinked,
    automatic
  ]);
  // This point is inside the exported PNG but outside the associated Photoshop layer.
  await clickAt(40, 30);
  assert.deepEqual(await selectedNames(page), [marked.name]);
  const bounds = await surface.boundingBox();
  const box = await page.locator('.selected-layer').boundingBox();
  assert.deepEqual(
    [
      Math.round(((box.x - bounds.x) * boardSize.width) / bounds.width),
      Math.round(((box.y - bounds.y) * boardSize.height) / bounds.height),
      Math.round((box.width * boardSize.width) / bounds.width),
      Math.round((box.height * boardSize.height) / bounds.height)
    ],
    [marked.x, marked.y, marked.width, marked.height]
  );
  assert.ok(
    (await page.locator('.layer-details .layer-extra dd').allTextContents()).includes(
      group.blendMode
    )
  );
  // Include collapsed descendants in the list check.
  assert.deepEqual(
    (await page.locator('.layer-row .layer-name').allTextContents()).sort(),
    [marked.name, unlinked.name, child.name, plain.name].sort()
  );
  await clickAt(165, 15);
  assert.deepEqual(await selectedNames(page), [unlinked.name]);
  const iconPath = (label) =>
    page.getByRole('button', { name: label, exact: true }).locator('svg path').getAttribute('d');
  assert.match(await iconPath('紧贴切图 · 徽章'), /^M4 2.5h7/);
  assert.match(await iconPath('框选切图 · 背包'), /^M2.5 5h5/);
});

test('插件画板可选框内外的普通子层，旧自动切图不生成额外热区', async (t) => {
  const { page, clickAt } = await openBoard(t, [
    pluginArchive,
    pluginBoard,
    marked,
    { ...automatic, marked: false }
  ]);
  await clickAt(90, 60);
  assert.deepEqual(await selectedNames(page), [child.name]);
  await clickAt(138, 60);
  assert.deepEqual(await selectedNames(page), [child.name]);
  await clickAt(196, 110);
  assert.deepEqual(await selectedNames(page), [plain.name]);
  for (const [x, y] of [
    [165, 90],
    [15, 128]
  ]) {
    await clickAt(x, y);
    await assertNoSelection(page);
  }
});

test('零标记插件画板显示整板 PNG，普通图层仍可选择', async (t) => {
  const { page, surface, clickAt } = await openBoard(t, [
    pluginArchive,
    pluginBoard,
    { ...pluginBoard, id: 5, key: '11', name: '其他画板', layers: [] },
    { ...marked, board: '11' }
  ]);
  const image = surface.getByRole('img', { name: board.name, exact: true });
  assert.equal(await image.isVisible(), true);
  assert.deepEqual(
    await image.evaluate(async (img) => {
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }),
    [boardSize.width, boardSize.height]
  );
  assert.equal(await surface.locator('img').count(), 1);
  await clickAt(90, 60);
  assert.deepEqual(await selectedNames(page), [child.name]);
  await clickAt(196, 110);
  assert.deepEqual(await selectedNames(page), [plain.name]);
  assert.equal(await page.locator('.layer-row').count(), 3);
});

test('旧插件完整画板可选已有普通图层，排除自动切图', async (t) => {
  const { page, clickAt, surface } = await openBoard(t, [
    pluginArchive,
    { ...board, layers: [group, child, plain] },
    automatic
  ]);
  assert.equal(await surface.locator('img').count(), 1);
  assert.equal(await page.locator('.layer-row').count(), 3);
  await clickAt(90, 60);
  assert.deepEqual(await selectedNames(page), [child.name]);
});

test('非插件完整画板仍可列出并点选普通图层', async (t) => {
  const { page, clickAt } = await openBoard(t, [
    { kind: 'archive', id: 1 },
    { ...board, layers: [plain] }
  ]);
  await clickAt(196, 110);
  assert.deepEqual(await selectedNames(page), [plain.name]);
  assert.equal(await page.locator('.selected-layer').isVisible(), true);
});

test('旧局部包保留未标记素材的图像，无可点选热区', async (t) => {
  const { page, clickAt } = await openBoard(t, [
    pluginArchive,
    {
      ...automatic,
      boardWidth: boardSize.width,
      boardHeight: boardSize.height
    }
  ]);
  assert.equal(
    await page.locator('.partial-board').getByRole('img', { name: automatic.name }).isVisible(),
    true
  );
  await clickAt(15, 128);
  await assertNoSelection(page);
  assert.equal(await page.locator('.layer-row').count(), 0);
});
