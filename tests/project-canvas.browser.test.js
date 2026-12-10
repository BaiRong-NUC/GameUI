import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { service } from './service.js';

test('项目画布按组聚合与授权移动，双击检查普通文字、切图和取色', async (t) => {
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
  async function upload(name, marked) {
    const label = {
      layerId: 20,
      name: '副标题',
      x: 24,
      y: 20,
      width: 72,
      height: 22,
      text: 'Play',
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
      layers: [],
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
    const archive = Buffer.from(
      zipSync({
        'manifest.json': strToU8(JSON.stringify(manifest)),
        'previews/a.png': preview,
        ...(marked && { 'slices/a.png': slice })
      })
    );
    const release = await post(admin, base + '/import', {
      multipart: {
        note: '交互验收',
        archive: { name: 'design.zip', mimeType: 'application/zip', buffer: archive }
      }
    });
    await post(admin, `/releases/${release.id}/confirm`, { data: {} });
    return release;
  }
  const page = await admin.newPage();
  await page.goto('/?project=' + project.id);
  await page.getByRole('heading', { name: '项目还没有可查看的交付' }).waitFor();
  const first = await upload('首页', false),
    second = await upload('设置', true);
  for (const release of [first, second]) {
    assert.ok(
      (
        await admin.request.patch(`/api${base}/documents/${release.doc}/group`, {
          data: { groupId: group.id }
        })
      ).ok()
    );
  }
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
  const position = `/api/releases/${first.id}/boards/${boardId}/position`;
  const peer = await designer.newPage();
  await peer.goto('/?project=' + project.id);
  const peerCard = peer.locator('.doc-artboard').filter({ hasText: '首页' });
  await peerCard.waitFor();
  await peer.getByRole('button', { name: '+', exact: true }).click();
  const peerScale = await peer.locator('.project-plane').getAttribute('data-scale');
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
  await card.waitFor();
  const docs = await (await admin.request.get(`/api${base}/documents?canvas=1`)).json();
  assert.equal(docs.find((d) => d.id === first.doc).boards[0].x, saved.x);
  await page.getByRole('button', { name: '查看全部' }).click();
  await page.getByRole('heading', { name: '全部画板' }).waitFor();
  await page.screenshot({ path: path.join(dir, 'overview.png') });
  await card.dblclick();
  const image = page.locator('.review-surface > img');
  await image.evaluate((i) => i.decode());
  const b = await image.boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 6);
  await page.locator('.review-props dd').getByText('Play', { exact: true }).first().waitFor();
  assert.equal(await page.locator('.review-guide').count(), 4);
  await page.getByLabel('选择开发平台').selectOption('mini');
  await page.locator('.review-guide').getByText('150rpx', { exact: true }).first().waitFor();
  await page.screenshot({ path: path.join(dir, 'inspect.png') });
  await page.getByRole('button', { name: '切图下载' }).click();
  await page.getByText('当前画板没有切图').waitFor();
  await page.getByRole('button', { name: '吸管' }).click();
  await image.hover();
  await page
    .locator('.pixel-loupe output')
    .getByText(/#38A8D0/)
    .waitFor();
  await page.getByRole('button', { name: '添加评论 (N)' }).click();
  await image.click();
  await page.getByLabel('评论内容').fill('核对标题边距');
  await post(designer, `/releases/${first.id}/comments`, {
    data: { board: boardId, x: 1, y: 1, w: 0, h: 0, body: '另一位成员的标注' }
  });
  await page.locator('.comment-body').getByText('另一位成员的标注').waitFor();
  assert.equal(await page.getByLabel('评论内容').inputValue(), '核对标题边距');
  await page.getByRole('button', { name: '发送评论' }).click();
  await page.locator('.comment-body').getByText('核对标题边距').waitFor();
  await page.getByRole('button', { name: '隐藏评论' }).click();
  assert.equal(await page.locator('.pins').isVisible(), false);
  await page.getByRole('button', { name: '历史版本' }).click();
  await page.getByRole('button', { name: /V1.*已确认/ }).waitFor();
  await page.locator('.review-tree').getByRole('button', { name: '设置' }).click();
  await page.getByRole('button', { name: '切图下载' }).click();
  await page.getByLabel('图片格式').selectOption('webp');
  await page.getByText('@2x', { exact: true }).click();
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
  await page.getByRole('heading', { name: '设置', exact: true }).waitFor();
  const removal = `/api/documents/${second.doc}`;
  const { token } = await (await admin.request.get(removal + '/removal')).json();
  assert.ok((await admin.request.delete(removal, { data: { token } })).ok());
  await page.getByRole('heading', { name: '全部画板' }).waitFor();
  assert.equal(await page.locator('.doc-artboard').count(), 1);
  assert.deepEqual(errors, []);
});
