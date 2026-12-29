import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { service } from './service.js';
import { alignPositions } from '../public/boards/board-alignment.js';

test('等距分布按实际画板尺寸计算，固定两端', () => {
  const boards = [
    { id: 1, x: 8, y: 10, width: 52, height: 20 },
    { id: 2, x: 31, y: 22, width: 35, height: 10 },
    { id: 3, x: 105, y: 100, width: 12, height: 17 }
  ];
  assert.deepEqual(
    alignPositions(boards, 'x', 'distribute').map((b) => b.x),
    [8, 65, 105]
  );
  assert.deepEqual(
    alignPositions(boards, 'y', 'distribute').map((b) => b.y),
    [10, 60, 100]
  );
});

test('七张重叠的不同尺寸画板可稳定排成一行或一列', () => {
  const stack = Array.from({ length: 7 }, (_, i) => ({
    id: 7 - i,
    x: 240,
    y: -16,
    width: 40 + i * 11,
    height: 90 - i * 4
  }));
  for (const [axis, cross, size] of [
    ['x', 'y', 'width'],
    ['y', 'x', 'height']
  ]) {
    const result = alignPositions(stack, axis, 'arrange');
    assert.deepEqual(
      result.map((b) => b.id),
      [1, 2, 3, 4, 5, 6, 7]
    );
    assert.equal(new Set(result.map((b) => b[cross])).size, 1);
    const gaps = result.slice(1).map((b, i) => b[axis] - result[i][axis] - result[i][size]);
    assert.ok(gaps[0] > 0);
    assert.equal(new Set(gaps).size, 1);
  }
});

test('项目画布按组聚焦与授权移动，双击检查普通文字、切图和取色', async (t) => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'design-canvas-'));
  const server = service(dir);
  await server.start();
  t.after(server.stop);
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const admin = await browser.newContext({
    baseURL: server.url,
    viewport: { width: 1280, height: 800 }
  });
  async function post(context, route, options) {
    const response = await context.request.post('/api' + route, options);
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  await post(admin, '/setup', { data: { name: '管理员', password: randomUUID() } });
  const project = await post(admin, '/projects', { data: { name: '画板审阅' } });
  const base = `/projects/${project.id}`;
  async function member(name, role) {
    const ctx = await browser.newContext({ baseURL: server.url });
    const { token } = await post(admin, base + '/invites', { data: { role } });
    await post(ctx, `/invites/${token}/accept`, { data: { name, password: randomUUID() } });
    return ctx;
  }
  const designer = await member('分组创建人', 'designer'),
    viewer = await member('开发成员', 'developer');
  const group = await post(designer, base + '/groups', { data: { name: 'Test' } });
  const preview = await sharp({
    create: { width: 120, height: 180, channels: 4, background: '#38a8d0' }
  })
    .png()
    .toBuffer();
  const slice = await sharp({
    create: { width: 12, height: 18, channels: 4, background: '#ef345a' }
  })
    .png()
    .toBuffer();
  async function upload(name, marked, prior, secondBoardName) {
    const label = {
      layerId: 20,
      zOrder: 0,
      name: '副标题',
      x: 24,
      y: 20,
      width: 72,
      height: 22,
      text: prior ? 'Play Again' : 'Play',
      font: 'Inter',
      fontSize: 12,
      color: '#ffffff',
      opacity: 0.5
    };
    const board = {
      id: '10',
      name,
      x: 0,
      y: 0,
      width: 120,
      height: 180,
      preview: 'previews/a.png',
      layers: [
        {
          layerId: 19,
          zOrder: 1,
          type: 'smart-object',
          name: '按钮底图',
          x: 12,
          y: 12,
          width: 96,
          height: 40
        },
        {
          layerId: 18,
          zOrder: 2,
          type: 'smart-object',
          name: '底图副本',
          x: 13,
          y: 13,
          width: 94,
          height: 38
        },
        { layerId: 40, type: 'group', name: '按钮区域', x: 10, y: 100, width: 100, height: 64 },
        {
          layerId: 41,
          parentId: 40,
          type: 'shape',
          name: 'Home 图标',
          shapeRadii: { topLeft: 1, topRight: 2, bottomRight: 3, bottomLeft: 4 },
          vectorFill: { color: { red: 58, grain: 24, blue: 8 } },
          fillOpacity: 0.65,
          x: 22,
          y: 113,
          width: 28,
          height: 24
        }
      ],
      texts: [label],
      slices: marked
        ? [
            {
              layerId: 30,
              name: '图标',
              marked: true,
              mode: 'frame',
              x: 4,
              y: 4,
              width: 12,
              height: 18,
              file: 'slices/a.png'
            }
          ]
        : []
    };
    const manifest = {
      schemaVersion: 2,
      kind: 'gameui-photoshop-delivery',
      document: name + '.psd',
      documentId: name,
      scope: 'full',
      coordinateSpace: 'document-pixels-to-artboard',
      designScale: { platform: 'ios', factor: 2 },
      artboards: [board]
    };
    if (secondBoardName)
      manifest.artboards.push({
        id: '11',
        name: secondBoardName,
        x: 120,
        y: 0,
        width: 120,
        height: 180,
        preview: 'previews/b.png',
        layers: [],
        slices: marked
          ? [{ ...board.slices[0], layerId: 31, name: '备用图标', file: 'slices/b.png' }]
          : []
      });
    const archive = Buffer.from(
      zipSync({
        'manifest.json': strToU8(JSON.stringify(manifest)),
        'previews/a.png': preview,
        ...(secondBoardName && { 'previews/b.png': preview }),
        ...(secondBoardName && marked && { 'slices/b.png': slice }),
        ...(marked && { 'slices/a.png': slice })
      })
    );
    const release = await post(admin, base + '/import', {
      multipart: {
        ...(prior && { doc: String(prior.doc), base: String(prior.id), head: String(prior.id) }),
        note: '交互验收',
        archive: { name: 'design.zip', mimeType: 'application/zip', buffer: archive }
      }
    });
    if (!prior) await post(admin, `/releases/${release.id}/confirm`, { data: {} });
    return release;
  }
  const page = await admin.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: '新建项目', exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: '下载 Photoshop 插件' }).count(), 0);
  await page.goto('/?project=' + project.id);
  await page.getByRole('heading', { name: '项目还没有可查看的交付' }).waitFor();
  const first = await upload('首页', false),
    second = await upload('设置', true);
  const tree = page.getByRole('navigation', { name: '设计文件列表' });
  await tree.getByRole('button', { name: '未分组', exact: true }).click();
  await tree.getByRole('button', { name: '选择画板 设置', exact: true }).waitFor();
  await page.getByRole('button', { name: '排序与筛选' }).click();
  await page.getByLabel(/^创建人/).selectOption({ label: '管理员' });
  await page.getByRole('button', { name: '应用', exact: true }).click();
  await tree.getByRole('button', { name: 'Test', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await tree.locator('[data-action-group="none"]').count(), 2);
  for (const context of [designer, viewer, await member('项目游客', 'viewer')]) {
    const memberPage = await context.newPage();
    await memberPage.goto(`/?project=${project.id}&group=none`);
    const memberTree = memberPage.getByRole('navigation', { name: '设计文件列表' });
    await memberTree
      .getByRole('button', { name: 'Test', exact: true })
      .getByTitle('创建人 · 分组创建人')
      .waitFor();
    const entry = memberTree.getByRole('button', { name: '选择画板 首页', exact: true });
    await entry.getByTitle('创建人 · 管理员').waitFor();
    await memberPage.getByRole('button', { name: '排序与筛选' }).click();
    await memberPage.getByLabel(/^创建人/).selectOption({ label: '管理员' });
    await memberPage.getByRole('button', { name: '应用', exact: true }).click();
    await memberTree
      .getByRole('button', { name: 'Test', exact: true })
      .waitFor({ state: 'detached' });
    await entry.hover();
    await memberTree.getByRole('button', { name: '首页 的更多操作' }).click();
    const menu = memberTree.locator('.board-action-menu:popover-open');
    assert.ok(await menu.getByRole('button', { name: '重命名', exact: true }).isDisabled());
    assert.ok(await menu.getByRole('button', { name: '删除', exact: true }).isDisabled());
    await memberPage.close();
  }
  for (const release of [first, second]) {
    assert.ok(
      (
        await admin.request.patch(`/api${base}/documents/${release.doc}/group`, {
          data: { groupId: group.id }
        })
      ).ok()
    );
  }
  await tree.locator(`[data-action-group="${group.id}"]`).nth(1).waitFor();
  assert.equal(await tree.getByRole('button', { name: '未分组', exact: true }).count(), 0);
  await page.getByRole('button', { name: '创建人 · 管理员 ×', exact: true }).click();
  await tree.getByRole('button', { name: '未分组', exact: true }).waitFor();
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByRole('heading', { name: '全部画板' }).waitFor();
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await page.getByRole('heading', { name: 'Test' }).waitFor();
  await page.locator('.doc-artboard').nth(1).waitFor();
  assert.equal(await page.locator('.doc-artboard').count(), 2);
  const card = page.locator('.doc-artboard').filter({ hasText: '首页' });
  const boardId = Number(await card.getAttribute('data-board-id'));
  const homeRow = tree.getByRole('button', { name: '选择画板 首页', exact: true });
  await homeRow.waitFor();
  assert.equal(await page.getByRole('button', { name: /新增设计文件|导入新版/ }).count(), 0);
  await tree
    .getByRole('button', { name: 'Test', exact: true })
    .getByTitle('创建人 · 分组创建人')
    .waitFor();
  assert.equal(
    await tree
      .getByRole('button', { name: '未分组', exact: true })
      .locator('.group-creator')
      .count(),
    0
  );
  assert.equal(await tree.locator('.file-line').count(), 0);
  assert.equal(await tree.locator('.canvas-board-row').count(), 2);
  const corners = (rows) =>
    rows.evaluateAll((nodes) =>
      nodes.map((n) => {
        const style = getComputedStyle(n);
        return [style.borderTopLeftRadius, style.borderBottomRightRadius];
      })
    );
  const twoJoined = [
    ['5px', '0px'],
    ['0px', '5px']
  ];
  assert.deepEqual(await corners(tree.locator('.canvas-board-row')), twoJoined);
  assert.equal(await homeRow.locator('.board-icon').count(), 1);
  assert.deepEqual(await homeRow.locator('.file-name, .file-creator').allTextContents(), [
    '首页',
    '管理员'
  ]);
  const center = async (element) => {
    const { x, y, width, height } = await element.boundingBox();
    return { x: x + width / 2, y: y + height / 2 };
  };
  const plane = page.locator('.project-plane');
  const viewport = page.getByRole('region', { name: '项目画布' });
  const before = await card.boundingBox();
  await homeRow.click();
  assert.equal(new URL(page.url()).searchParams.has('group'), false);
  assert.equal(await tree.locator('.canvas-group-selected').count(), 0);
  assert.equal(await plane.locator('.canvas-folder-frame').count(), 0);
  const route = page.url();
  assert.deepEqual(await card.boundingBox(), before);
  assert.equal(await tree.locator('.canvas-board-link[aria-pressed="true"]').count(), 1);
  assert.deepEqual(await corners(tree.locator('.canvas-board-row:has([aria-pressed="true"])')), [
    ['5px', '5px']
  ]);
  assert.equal(await card.getAttribute('aria-pressed'), 'true');
  const otherRow = tree.getByRole('button', { name: '选择画板 设置' });
  await otherRow.hover();
  const colors = (entry) =>
    entry.evaluate((node) => [
      getComputedStyle(node.parentElement).backgroundColor,
      getComputedStyle(node).backgroundColor
    ]);
  assert.deepEqual(await colors(homeRow), ['rgb(219, 232, 255)', 'rgba(0, 0, 0, 0)']);
  assert.deepEqual(await colors(otherRow), ['rgb(237, 243, 255)', 'rgba(0, 0, 0, 0)']);
  assert.ok(
    Math.abs(
      (await center(homeRow.locator('.file-name'))).y -
        (await center(homeRow.locator('.file-creator'))).y
    ) < 1.5
  );
  await page.locator('.sidebar').screenshot({ path: path.join(dir, 'sidebar.png') });
  const scale = await plane.getAttribute('data-scale');
  await homeRow.dblclick();
  assert.equal(page.url(), route);
  assert.equal(await plane.getAttribute('data-scale'), scale);
  const located = await center(card),
    middle = await center(viewport);
  assert.ok(Math.abs(located.x - middle.x) < 1 && Math.abs(located.y - middle.y) < 1);
  await page.getByRole('button', { name: '适配画布' }).click();
  await page.locator('.doc-artboard').filter({ hasText: '设置' }).click();
  assert.equal(
    await tree.getByRole('button', { name: '选择画板 设置' }).getAttribute('aria-pressed'),
    'true'
  );
  assert.equal(await homeRow.getAttribute('aria-pressed'), 'false');
  await tree.getByRole('button', { name: '未分组', exact: true }).click();
  await page.locator('.canvas-heading').getByText('0 个画板').waitFor();
  assert.equal(await plane.locator('.doc-artboard').count(), 2);
  assert.equal(await plane.locator('.canvas-folder-frame').isVisible(), false);
  await tree.getByRole('button', { name: 'Test，2 个文件' }).click();
  await homeRow.dblclick();
  assert.equal(await plane.locator('.doc-artboard').count(), 2);
  assert.equal(await card.getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: '适配画布' }).click();
  const position = `/api/releases/${first.id}/boards/${boardId}/position`;
  const peer = await designer.newPage();
  await peer.goto('/?project=' + project.id);
  const peerCard = peer.locator('.doc-artboard').filter({ hasText: '首页' });
  await peerCard.waitFor();
  await peer.getByRole('button', { name: '+', exact: true }).click();
  const peerScale = await peer.locator('.project-plane').getAttribute('data-scale');
  await peerCard.click();
  assert.equal((await viewer.request.put(position, { data: { x: 1, y: 1 } })).status(), 403);
  assert.equal((await designer.request.put(position, { data: { x: 1, y: 1 } })).status(), 200);
  const viewerId = (await (await viewer.request.get('/api/session')).json()).user.id;
  assert.ok((await admin.request.patch(`/api${base}/lead`, { data: { uid: viewerId } })).ok());
  assert.equal((await viewer.request.put(position, { data: { x: 2, y: 2 } })).status(), 200);
  const rect = await card.boundingBox();
  const cx = rect.x + rect.width / 2,
    cy = rect.y + rect.height / 2;
  const moved = page.waitForResponse(
    (r) => r.url().endsWith(position) && r.request().method() === 'PUT'
  );
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 35, cy + 16, { steps: 5 });
  await page.mouse.up();
  const saved = await (await moved).json();
  await peer.waitForFunction(({ x, y }) => {
    const card = [...document.querySelectorAll('.doc-artboard')].find(
      (c) => c.textContent === '首页'
    );
    return card?.dataset.x === String(x) && card.dataset.y === String(y);
  }, saved);
  assert.equal(await peer.locator('.project-plane').getAttribute('data-scale'), peerScale);
  assert.equal(await peerCard.getAttribute('aria-pressed'), 'true');
  await card.waitFor();
  const docs = await (await admin.request.get(`/api${base}/documents?canvas=1`)).json();
  assert.equal(docs.find((d) => d.id === first.doc).boards[0].x, saved.x);
  const other = page.locator('.doc-artboard').filter({ hasText: '设置' });
  const otherId = Number(await other.getAttribute('data-board-id'));
  const batch = `/api${base}/board-positions`;
  const invalid = await admin.request.put(batch, {
    data: {
      positions: [
        { id: boardId, release: first.id, x: 9999, y: 9999 },
        { id: otherId, release: first.id, x: 9, y: 9 }
      ]
    }
  });
  assert.equal(invalid.status(), 404);
  const conflict = await admin.request.put(batch, {
    data: {
      positions: [
        { id: boardId, release: first.id, x: 9999, y: 9999, expected: { x: saved.x, y: saved.y } },
        { id: otherId, release: second.id, x: 9, y: 9, expected: { x: 8888, y: 8888 } }
      ]
    }
  });
  assert.equal(conflict.status(), 409);
  const unchanged = await (await admin.request.get(`/api${base}/documents?canvas=1`)).json();
  assert.equal(unchanged.find((d) => d.id === first.doc).boards[0].x, saved.x);
  await page.getByRole('button', { name: '适配画布' }).click();
  const a = await card.boundingBox(),
    z = await other.boundingBox();
  const leftEdge = Math.min(a.x, z.x),
    topEdge = Math.min(a.y, z.y);
  await page.keyboard.down('Shift');
  await page.mouse.move(leftEdge - 7, topEdge - 7);
  await page.mouse.down();
  await page.mouse.move(
    Math.max(a.x + a.width, z.x + z.width) + 3,
    Math.max(a.y + a.height, z.y + z.height) + 3,
    { steps: 5 }
  );
  await page.locator('.board-marquee:visible').waitFor();
  assert.equal(await plane.locator('[aria-pressed="true"]').count(), 2);
  assert.deepEqual(await corners(tree.locator('.canvas-board-row')), twoJoined);
  await page.screenshot({ path: path.join(dir, 'marquee.png') });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const boardCoords = (card) => card.evaluate((n) => [Number(n.dataset.x), Number(n.dataset.y)]);
  const oldA = await boardCoords(card),
    oldZ = await boardCoords(other);
  const source = await center(card);
  const batchResult = page.waitForResponse(
    (r) => r.url().endsWith(batch) && r.request().method() === 'PUT'
  );
  await page.mouse.move(source.x, source.y);
  await page.mouse.down();
  await page.mouse.move(source.x + 48, source.y + 24, { steps: 5 });
  await page.mouse.up();
  assert.deepEqual(await (await batchResult).json(), { updated: 2 });
  const newA = await boardCoords(card),
    newZ = await boardCoords(other);
  assert.ok(newA[0] !== oldA[0] && newA[1] !== oldA[1]);
  assert.deepEqual([newA[0] - oldA[0], newA[1] - oldA[1]], [newZ[0] - oldZ[0], newZ[1] - oldZ[1]]);
  assert.equal(await tree.locator('.canvas-board-link[aria-pressed="true"]').count(), 2);
  const undo = async () => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith(batch) && r.request().method() === 'PUT'
    );
    await page.keyboard.press('Control+z');
    assert.ok((await response).ok());
  };
  await undo();
  assert.deepEqual(await boardCoords(card), oldA);
  assert.deepEqual(await boardCoords(other), oldZ);
  const arrange = async (name) => {
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.board-align-tools button').disabled);
  };
  await arrange('横向排列');
  const horizontalA = await boardCoords(card),
    horizontalB = await boardCoords(other);
  assert.equal(horizontalA[1], horizontalB[1]);
  assert.ok(Math.abs(horizontalA[0] - horizontalB[0]) > 120);
  await arrange('纵向排列');
  const verticalA = await boardCoords(card),
    verticalB = await boardCoords(other);
  assert.equal(verticalA[0], verticalB[0]);
  assert.ok(Math.abs(verticalA[1] - verticalB[1]) > 180);
  await undo();
  assert.deepEqual(await boardCoords(card), horizontalA);
  await undo();
  assert.deepEqual(await boardCoords(card), oldA);
  await page.getByRole('button', { name: '顶对齐', exact: true }).click();
  await page.waitForFunction(
    () =>
      new Set([...document.querySelectorAll('.doc-artboard')].map((n) => n.dataset.y)).size === 1
  );
  await page.getByRole('button', { name: '适配画布' }).click();
  await homeRow.click();
  const snapStart = await center(card);
  await page.mouse.move(snapStart.x, snapStart.y);
  await page.mouse.down();
  await page.mouse.move(snapStart.x + 22, snapStart.y + 3, { steps: 3 });
  await page.locator('.board-guides i').first().waitFor();
  assert.equal((await boardCoords(card))[1], (await boardCoords(other))[1]);
  await page.screenshot({ path: path.join(dir, 'alignment.png') });
  await page.mouse.up();
  assert.equal(await page.locator('.board-guides i').count(), 0);
  assert.equal(await page.getByRole('button', { name: '查看全部', exact: true }).count(), 0);
  await tree.getByRole('button', { name: 'Test', exact: true }).click();
  await page.getByRole('heading', { name: 'Test' }).waitFor();
  await page.screenshot({ path: path.join(dir, 'overview.png') });
  let releaseResponse;
  const gate = new Promise((resolve) => {
    releaseResponse = resolve;
  });
  await page.route(
    `**/api/releases/${first.id}`,
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 }
  );
  await card.dblclick();
  await page.getByRole('status').filter({ hasText: '正在打开画板' }).waitFor();
  assert.equal(await page.locator('.shell').count(), 0);
  releaseResponse();
  const image = page.locator('.review-surface > img');
  await image.evaluate((i) => i.decode());
  assert.equal(new URL(page.url()).searchParams.get('board'), String(boardId));
  const b = await image.boundingBox();
  const reviewTree = page.locator('.review-tree');
  await reviewTree.getByTitle('创建人 · 分组创建人').waitFor();
  await reviewTree.getByRole('button', { name: '设置', exact: true }).hover();
  await page.locator('.review-tree-preview:visible').waitFor();
  await reviewTree.getByRole('button', { name: '搜索画板' }).click();
  await reviewTree.getByRole('searchbox').fill('不存在');
  assert.equal(await reviewTree.locator('.review-board-entry').count(), 0);
  await reviewTree.getByRole('button', { name: '搜索画板' }).click();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 6);
  await page.locator('.review-hover').waitFor();
  assert.equal(await page.locator('.review-hover-line').count(), 4);
  assert.equal(await page.locator('.review-selection').count(), 0);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 6);
  const properties = page.locator('.review-properties');
  await properties.getByText('50.00%', { exact: true }).waitFor();
  const selection = page.locator('.review-selection');
  assert.equal(await selection.getAttribute('data-layer-name'), '副标题');
  assert.deepEqual(await page.locator('.review-guide b').allTextContents(), [
    '12pt',
    '12pt',
    '10pt',
    '69pt'
  ]);
  const snippet = properties.locator('pre code');
  assert.match(await snippet.innerText(), /UILabel/);
  assert.ok((await snippet.locator('span').count()) > 1);
  await properties.getByRole('button', { name: '代码语言，Objective-C' }).click();
  await properties.getByRole('button', { name: 'Swift', exact: true }).click();
  const swift = await snippet.textContent();
  assert.match(swift, /let label = UILabel\(\)/);
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text) => {
          window.copiedSnippet = text;
        }
      }
    })
  );
  await properties.getByRole('button', { name: '复制代码' }).click();
  assert.equal(await page.evaluate(() => window.copiedSnippet), swift);
  await page.mouse.move(b.x + (b.width * 15) / 120, b.y + (b.height * 30) / 180);
  assert.equal(await page.locator('.review-hover').getAttribute('data-layer-name'), '按钮底图');
  assert.deepEqual(await page.locator('.review-guide b').allTextContents(), [
    '6pt',
    '6pt',
    '4pt',
    '5pt'
  ]);
  assert.equal(await page.locator('.review-hover-line').count(), 0);
  await page.getByRole('button', { name: '选择开发平台' }).click();
  await page.getByRole('spinbutton', { name: '目标宽度' }).fill('240');
  await page.keyboard.press('Escape');
  assert.equal(await selection.getAttribute('data-layer-name'), '副标题');
  const choosePlatform = async (key) => {
    await page.getByRole('button', { name: '选择开发平台' }).click();
    const form = page.getByRole('form', { name: '开发平台设置' });
    await form.locator(`label:has(input[value="${key}"])`).click();
    await form.getByRole('button', { name: '确定' }).click();
  };
  await choosePlatform('mini');
  await properties.locator('dd').getByText('450rpx', { exact: true }).waitFor();
  await choosePlatform('pixel');
  await page.mouse.click(b.x + (b.width * 30) / 120, b.y + (b.height * 120) / 180);
  await properties
    .locator('.review-style-section')
    .getByText('Home 图标', { exact: true })
    .filter({ visible: true })
    .waitFor();
  await properties.getByText('100.00%', { exact: true }).waitFor();
  assert.deepEqual(await properties.locator('.review-style-corners span').allTextContents(), [
    '1px',
    '2px',
    '4px',
    '3px'
  ]);
  const fill = properties.getByRole('button', { name: /选择颜色格式/ });
  await fill.click();
  const formats = properties.locator('.review-color-menu:popover-open');
  await formats.waitFor();
  assert.equal(await formats.getByRole('button').count(), 5);
  await formats.getByRole('button', { name: /AHEX/ }).click();
  assert.match(await fill.innerText(), /#A63A1808/);
  await fill.click();
  await formats.getByRole('button', { name: /HEXA/ }).click();
  assert.match(await fill.innerText(), /#3A1808A6/);
  await fill.click();
  await properties.getByRole('heading', { name: '颜色', exact: true }).click();
  assert.equal(await formats.count(), 0);
  await page.mouse.move(b.x + (b.width * 15) / 120, b.y + (b.height * 105) / 180);
  assert.deepEqual(await page.locator('.review-guide b').allTextContents(), [
    '12px',
    '60px',
    '13px',
    '27px'
  ]);
  await page.screenshot({ path: path.join(dir, 'inspect.png') });
  await page.locator('.review-viewport').click({ position: { x: 4, y: 5 } });
  assert.equal(await properties.isVisible(), false);
  assert.equal(await selection.count(), 0);
  assert.deepEqual(await image.boundingBox(), b);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 6);
  await properties.getByText('50.00%', { exact: true }).waitFor();
  await page.getByTitle('缩放比例').click();
  await page.getByRole('button', { name: '150%', exact: true }).click();
  assert.equal(await page.getByTitle('缩放比例').innerText(), '150%');
  await page.keyboard.press('Control+-');
  assert.equal(await page.getByTitle('缩放比例').innerText(), '125%');
  await page.getByTitle('缩放比例').click();
  await page.getByRole('button', { name: '适配', exact: true }).click();
  await page.getByRole('button', { name: '切图下载' }).click();
  await page.getByText('当前画板没有切图').waitFor();
  await page.getByRole('button', { name: '吸管' }).click();
  await image.hover();
  await page
    .locator('.pixel-loupe output')
    .getByText(/#38A8D0/)
    .waitFor();
  await page.locator('.review-top').getByRole('button', { name: '标注', exact: true }).click();
  await page.getByRole('button', { name: '添加评论 (N)' }).click();
  await image.click();
  const composer = page.locator('.review-viewport .floating-comment-editor');
  await composer.getByText('点评论').waitFor();
  const draftText = composer.getByRole('textbox', { name: '评论内容' });
  await draftText.fill('核对标题边距');
  await post(designer, `/releases/${first.id}/comments`, {
    data: { board: boardId, x: 1, y: 1, w: 0, h: 0, body: '另一位成员的标注' }
  });
  await page.getByRole('button', { name: '定位第 1 条评论，分组创建人' }).waitFor();
  assert.equal(await draftText.inputValue(), '核对标题边距');
  await composer.getByRole('button', { name: '发送评论' }).click();
  await composer.waitFor({ state: 'hidden' });
  await page.locator('.comment-body').getByText('另一位成员的标注').waitFor();
  await page.locator('.comment-body').getByText('核对标题边距').waitFor();
  await page.getByRole('button', { name: '隐藏评论' }).click();
  assert.equal(await page.locator('.pins').isVisible(), false);
  await page.getByRole('button', { name: '历史版本' }).click();
  await page.getByRole('button', { name: /V1.*已确认/ }).waitFor();
  await page.locator('.review-tree').getByRole('button', { name: '设置' }).click();
  const bounds = page.locator('.review-slice-box');
  await bounds.waitFor();
  assert.equal(await bounds.locator('b').isVisible(), false);
  assert.equal(await bounds.evaluate((node) => getComputedStyle(node).pointerEvents), 'none');
  const separator = page.getByRole('separator', { name: '调整检查栏宽度' });
  const inspector = page.locator('.review-side');
  const startWidth = (await inspector.boundingBox()).width;
  const grip = await center(separator);
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x - 150, grip.y);
  await page.mouse.up();
  assert.ok((await inspector.boundingBox()).width >= startWidth + 149);
  await page.reload();
  await separator.waitFor();
  assert.ok((await inspector.boundingBox()).width >= startWidth + 149);
  await page.getByRole('button', { name: '代码', exact: true }).click();
  await inspector.getByRole('button', { name: '复制代码' }).scrollIntoViewIfNeeded();
  const wideGrip = await center(separator);
  await page.mouse.move(wideGrip.x, wideGrip.y);
  await page.mouse.down();
  await page.mouse.move(wideGrip.x + 100, wideGrip.y);
  await page.mouse.up();
  assert.ok(Math.abs((await inspector.boundingBox()).width - startWidth - 50) <= 1);
  await page.getByRole('button', { name: '切图下载' }).click();
  assert.equal(await bounds.locator('b').isVisible(), true);
  const download = page.getByRole('link', { name: '下载 1 个切图' });
  const defaults = await download.getAttribute('href');
  assert.match(defaults, /compression=none/);
  const pngZip = await admin.request.get(defaults);
  assert.ok(pngZip.ok());
  assert.deepEqual(
    Object.keys(unzipSync(await pngZip.body()))
      .map((file) => file.split('/').at(-1))
      .sort(),
    ['a.png', 'a@2x.png', 'a@3x.png']
  );
  await bounds.click();
  assert.equal(await page.locator('.review-slices .review-primary').getAttribute('href'), null);
  await page.getByLabel('全选', { exact: false }).check();
  await page.getByLabel('下载切图样式').selectOption('webp');
  await page.getByLabel('高清视网膜 @3x').uncheck();
  const url = await page.getByRole('link', { name: '下载 1 个切图' }).getAttribute('href');
  const response = await admin.request.get(url);
  assert.ok(response.ok());
  const entries = Object.entries(unzipSync(await response.body()));
  assert.equal(entries.length, 2);
  const sizes = await Promise.all(
    entries.map(async ([, bytes]) => (await sharp(Buffer.from(bytes)).metadata()).width)
  );
  assert.deepEqual(
    sizes.sort((a, b) => a - b),
    [6, 12]
  );
  await page.goto(`/?project=${project.id}&doc=${second.doc}`);
  await page.locator('.review-surface').getByRole('img', { name: '设置', exact: true }).waitFor();
  const removal = `/api/documents/${second.doc}`;
  const { token } = await (await admin.request.get(removal + '/removal')).json();
  assert.ok((await admin.request.delete(removal, { data: { token } })).ok());
  await page.getByRole('heading', { name: '全部画板' }).waitFor();
  assert.equal(await page.locator('.doc-artboard').count(), 1);
  for (const name of ['A', 'B', 'C']) await upload(name, false);
  const ungrouped = tree.getByRole('button', { name: '未分组', exact: true });
  await ungrouped.click();
  const rows = tree
    .locator('.file-group')
    .filter({ has: page.getByRole('button', { name: '未分组', exact: true }) })
    .locator('.canvas-board-row');
  await rows.nth(2).waitFor();
  assert.deepEqual(await corners(rows), [
    ['5px', '0px'],
    ['0px', '0px'],
    ['0px', '5px']
  ]);
  await plane.getByRole('button', { name: 'A', exact: true }).click();
  await plane.getByRole('button', { name: 'C', exact: true }).click({ modifiers: ['Shift'] });
  assert.deepEqual(await corners(rows), [
    ['5px', '5px'],
    ['0px', '0px'],
    ['5px', '5px']
  ]);
  const choices = rows.locator('.canvas-board-link');
  await choices.nth(2).click();
  await choices.first().click({ modifiers: ['Shift'] });
  assert.equal(await plane.locator('[aria-pressed="true"]').count(), 3);
  assert.equal(await rows.locator('[aria-pressed="true"]').count(), 3);
  assert.deepEqual(await corners(rows), [
    ['5px', '0px'],
    ['0px', '0px'],
    ['0px', '5px']
  ]);
  await choices.nth(1).click({ modifiers: ['Shift'] });
  assert.equal(await rows.locator('[aria-pressed="true"]').count(), 2);
  assert.notEqual(
    await choices.nth(1).evaluate((n) => getComputedStyle(n).outlineColor),
    'rgb(200, 239, 163)'
  );
  await choices.nth(1).click({ modifiers: ['Control'] });
  assert.equal(await plane.locator('[aria-pressed="true"]').count(), 1);

  const draft = await upload('首页', false, first);
  const design = await (await admin.request.get(`/api/releases/${draft.id}`)).json();
  const board = design.items.find((item) => item.kind === 'board');
  await page.goto(`/?project=${project.id}&doc=${first.doc}&board=${board.id}`);
  await page.getByRole('button', { name: '历史版本', exact: true }).click();
  const rail = inspector.locator('.branch-rail');
  await rail.getByText(/总占用 \d/).waitFor();
  await rail.getByRole('button', { name: /V1，起始版本/ }).click();
  await rail.getByRole('link', { name: '查看 V1 画板' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('version'), String(first.id));
  await page.reload();
  await rail.getByRole('button', { name: /展开/ }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /V2，源自 V1/ })
    .click();
  await rail.getByRole('link', { name: '查看 V2 画板' }).click();
  await inspector.getByRole('heading', { name: '样式信息' }).waitFor();
  await page.getByRole('button', { name: '历史版本', exact: true }).click();
  await inspector.getByRole('button', { name: '确认交付 V2' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认并发布' }).click();
  await rail.getByRole('button', { name: /V2，源自 V1.*已确认/ }).waitFor();
  for (const number of [2, 1]) {
    await rail.getByRole('button', { name: `V${number} 版本操作` }).click();
    await rail.getByRole('button', { name: `删除 V${number}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认删除' }).click();
  }
  await page.locator('.review-file').getByText('此设计文件暂无交付版本。').waitFor();
  assert.equal(new URL(page.url()).searchParams.has('board'), false);
  assert.equal(new URL(page.url()).searchParams.get('doc'), String(first.doc));
  await page.getByRole('button', { name: '返回项目画布' }).click();
  await page.getByRole('heading', { name: '全部画板' }).waitFor();

  await t.test('已打开的详情跟随画板菜单，固定历史书签保留交付快照', async () => {
    const original = await upload('主画板', true, null, '备用板');
    const latest = await upload('主画板', true, original, '备用板');
    const documentUrl = `/?project=${project.id}&doc=${original.doc}`;
    await page.goto(documentUrl);
    const previewImage = (name) =>
      page.locator('.review-surface').getByRole('img', { name, exact: true });
    await previewImage('主画板').waitFor();
    const originalId = new URL(page.url()).searchParams.get('board');
    const manager = await admin.newPage();
    manager.setDefaultTimeout(6500);
    await manager.goto(`/?project=${project.id}&group=none`);
    async function boardMenu(name, action) {
      await manager.getByRole('button', { name: `${name} 的更多操作`, exact: true }).click();
      await manager
        .locator('.board-action-menu:popover-open')
        .getByRole('button', { name: action, exact: true })
        .click();
    }
    const dialog = manager.getByRole('dialog');
    await boardMenu('主画板', '重命名');
    await dialog.getByRole('textbox').fill('主画板定稿');
    await dialog.getByRole('button', { name: '确定' }).click();
    await previewImage('主画板定稿').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('board'), originalId);

    await boardMenu('主画板定稿', '移动至分组');
    await manager
      .getByRole('group', { name: '移动至分组' })
      .getByRole('button', { name: 'Test', exact: true })
      .click();
    const reviewGroup = page
      .locator('.review-tree details')
      .filter({ has: page.locator('summary').filter({ hasText: group.name }) });
    await reviewGroup.getByRole('button', { name: '主画板定稿', exact: true }).waitFor();
    await page.goto(`${documentUrl}&tab=assets`);
    await page
      .locator('.slice-board-heading')
      .getByRole('heading', { name: '主画板定稿' })
      .waitFor();

    await page.goto(`${documentUrl}&tab=layers`);
    const choices = page.locator(`.review-tree [data-release-id="${latest.id}"]`);
    await choices.first().waitFor();
    assert.deepEqual((await choices.allTextContents()).sort(), ['主画板定稿', '备用板'].sort());
    const fallbackId = await choices.filter({ hasText: '备用板' }).getAttribute('data-board-id');
    const historyLength = await page.evaluate(() => history.length);
    await manager.locator(`[data-group="${group.id}"]`).click();
    await boardMenu('主画板定稿', '删除');
    await dialog.getByRole('button', { name: '删除', exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get('board') === fallbackId);
    await choices.filter({ hasText: '主画板定稿' }).waitFor({ state: 'detached' });
    assert.deepEqual(await choices.allTextContents(), ['备用板']);
    assert.equal(await choices.getAttribute('aria-current'), 'page');
    assert.equal(await page.evaluate(() => history.length), historyLength);
    await page.goBack();
    await page.getByRole('heading', { name: '备用图标', exact: true }).waitFor();
    assert.deepEqual(await page.locator('.slice-board-heading h3').allTextContents(), ['备用板']);
    const visibleZip = await page
      .getByRole('link', { name: '下载可见切图（1）' })
      .getAttribute('href');
    const archive = await admin.request.get(visibleZip);
    assert.ok(archive.ok());
    assert.deepEqual(
      Object.keys(unzipSync(await archive.body())).map((file) => path.basename(file)),
      ['b.png']
    );

    await page.goto(`${documentUrl}&board=${originalId}`);
    await previewImage('备用板').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('board'), fallbackId);
    const historical = await (await admin.request.get(`/api/releases/${original.id}`)).json();
    const historicalBoard = historical.items.find((b) => b.kind === 'board' && b.name === '主画板');
    const bookmark = `${documentUrl}&board=${historicalBoard.id}&version=${original.id}`;
    await page.goto(bookmark);
    await previewImage('主画板').waitFor();
    await page.getByRole('button', { name: '历史版本', exact: true }).click();
    await inspector.getByRole('button', { name: /V2，源自 V1/ }).click();
    await previewImage('备用板').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('version'), String(latest.id));

    await page.goto(bookmark + '&tab=compare');
    await page.getByRole('combobox', { name: '交付版本' }).selectOption(String(latest.id));
    const link = page.getByRole('link', { name: '查看 V2 画板' });
    await link.waitFor();
    assert.equal(new URL(await link.getAttribute('href')).searchParams.get('board'), fallbackId);
    await link.click();
    await previewImage('备用板').waitFor();

    await boardMenu('备用板', '删除');
    await dialog.getByRole('button', { name: '删除', exact: true }).click();
    await page.getByRole('heading', { name: '全部画板' }).waitFor();
    assert.equal(new URL(page.url()).searchParams.has('doc'), false);
    await page.goto(documentUrl);
    await page.getByRole('heading', { name: '全部画板' }).waitFor();
    await page.goto(bookmark);
    await previewImage('主画板').waitFor();
    await manager.close();
  });
  assert.deepEqual(errors, []);
});
