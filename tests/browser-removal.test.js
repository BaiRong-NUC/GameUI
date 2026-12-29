import { openReviewPanel, returnToCanvas } from './canvas-sidebar.js';
import { openLegacyImport } from './legacy-upload.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
import { service } from './service.js';

test('真实浏览器 · 在交付时间线核对、取消和逐版删除', async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'gameui-browser-removal-'));
  const server = service(data);
  await server.start();
  t.after(async () => {
    await server.stop();
    fs.rmSync(data, { recursive: true, force: true });
  });
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const context = await browser.newContext({ baseURL: server.url, locale: 'zh-CN' });
  const root = await context.newPage();
  root.setDefaultTimeout(6500);
  const errors = [],
    deletes = [];
  root.on('pageerror', (error) => errors.push(error.message));
  root.on('request', (r) => {
    if (r.method() === 'DELETE') deletes.push(r.url());
  });
  const password = 'Browser-cleanup-test123';
  async function post(url, data, client = root.request) {
    const res = await client.post('/api' + url, { data });
    assert.ok(res.ok(), await res.text());
    return res.json();
  }
  await post('/setup', { name: '另一名称的管理员', password });
  const { id: pid } = await post('/projects', { name: '浏览器隔离项目' });
  const paint = async (color) =>
    sharp({ create: { width: 40, height: 32, channels: 3, background: color } })
      .png()
      .toBuffer();
  const file = async (color) => ({
    name: '登录页.png',
    mimeType: 'image/png',
    buffer: await paint(color)
  });
  async function upload(color, prior, head = prior, client = root.request, note = color) {
    const opts = { format: 'image', source: await file(color), note };
    if (prior)
      Object.assign(opts, {
        doc: String(prior.doc),
        base: String(prior.id),
        head: String(head.id)
      });
    const res = await client.post(`/api/projects/${pid}/import`, { multipart: opts });
    assert.ok(res.ok(), await res.text());
    return res.json();
  }
  const first = await upload('red');
  await post(`/releases/${first.id}/confirm`, {});
  const linked = await context.newPage();
  await linked.route('**/api/me/design-updates', (route) =>
    route.fulfill({
      json: [
        {
          pid,
          doc: first.doc,
          release: first.id,
          sender: '设计师',
          title: '登录页',
          canView: true,
          project: '浏览器隔离项目',
          created: new Date().toISOString()
        }
      ]
    })
  );
  await linked.goto('/');
  await linked.getByRole('button', { name: '信箱' }).click();
  await linked.getByRole('link', { name: '查看设计' }).click();
  await linked.locator('.review-surface img').waitFor();
  const bookmark = new URL(linked.url());
  assert.equal(bookmark.searchParams.get('version'), String(first.id));
  assert.ok(bookmark.searchParams.get('board'));
  await linked.goBack();
  await linked.getByRole('heading', { name: '项目库', exact: true }).waitFor();
  await linked.goForward();
  await linked.locator('.review-surface img').waitFor();
  assert.equal(linked.url(), bookmark.href);
  await root.goto(`/?project=${pid}&doc=${first.doc}&tab=release`);
  await root.getByRole('heading', { name: 'V1 交付变更' }).waitFor();
  assert.equal(new URL(root.url()).searchParams.get('tab'), 'compare');
  await root.getByRole('button', { name: '⤢ 展开' }).click();
  const single = root.locator('dialog .single-version');
  await single.locator('[data-version="1"][aria-current]').waitFor();
  assert.equal(await single.getByRole('button', { name: '适配' }).count(), 0);
  assert.ok((await single.locator('.graph-viewport').boundingBox()).height < 180);
  await single.getByRole('button', { name: 'V1 版本操作' }).click();
  await single.getByRole('button', { name: '删除 V1' }).waitFor();
  await root.keyboard.press('Escape');
  await root.getByRole('button', { name: '关闭' }).click();
  const discarded = await upload('purple', first);
  const removal = await (await root.request.get(`/api/releases/${discarded.id}/removal`)).json();
  const discardedResponse = await root.request.delete(`/api/releases/${discarded.id}`, {
    data: { token: removal.token }
  });
  assert.equal(discardedResponse.status(), 200);
  const middle = await upload('blue', first);
  await linked.reload();
  const image = linked.locator('.review-surface > img');
  await image.waitFor();
  assert.match(await image.getAttribute('src'), new RegExp(`/releases/${first.id}/`));
  await linked.goto(`/?project=${pid}&doc=${first.doc}&version=${discarded.id}&board=99999`);
  await image.waitFor();
  assert.match(await image.getAttribute('src'), new RegExp(`/releases/${middle.id}/`));
  assert.notEqual(new URL(linked.url()).searchParams.get('board'), '99999');
  assert.equal(new URL(linked.url()).searchParams.has('version'), false);
  await linked.goto(`/?project=${pid}&doc=99999&board=99999`);
  await linked.getByRole('heading', { name: '全部画板' }).waitFor();
  assert.equal(new URL(linked.url()).searchParams.has('doc'), false);
  await linked.close();
  await root.goto(`/?project=${pid}&doc=${first.doc}&tab=compare`);
  await root.getByRole('button', { name: 'V2，源自 V1，blue' }).waitFor();
  await root.getByRole('button', { name: '⤢ 展开' }).click();
  await root.locator('.graph-storage-edge', { hasText: /\+\d/ }).waitFor();
  await root.getByRole('button', { name: '关闭' }).click();
  await root.locator('.branch-rail .graph-storage-total', { hasText: /总占用 \d/ }).waitFor();
  assert.equal(await root.getByLabel('交付版本').inputValue(), String(middle.id));
  assert.equal(await root.getByLabel('对照版本').inputValue(), String(first.id));
  await post(`/releases/${middle.id}/confirm`, {});
  const last = await upload('green', middle);
  const artist = await browser.newContext({ baseURL: server.url });
  const { token } = await post(`/projects/${pid}/invites`, { role: 'designer' });
  await post('/invites/' + token + '/accept', { name: 'root', password }, artist.request);
  const peer = await artist.newPage();
  await peer.goto(`/?project=${pid}&doc=${first.doc}`);
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
  await openReviewPanel(peer, '版本比较');
  await peer.getByRole('heading', { name: '版本分支' }).waitFor();
  await peer.locator('.timeline-storage', { hasText: /\+\d/ }).first().waitFor();
  assert.equal(await peer.getByRole('button', { name: /删除 V/ }).count(), 0);

  await root.goto(`/?project=${pid}&doc=${first.doc}`);
  await openReviewPanel(root, '版本比较');
  const dialog = root.getByRole('dialog');
  async function review(number) {
    await click(root, `V${number} 版本操作`);
    await click(root, `删除 V${number}`);
    await dialog.getByRole('button', { name: '确认删除' }).waitFor();
  }
  const selected = root.getByLabel('交付版本');
  await review(2);
  await dialog.getByText('「登录页.png」的交付 V2（已确认）及其 0 条标注将永久删除。').waitFor();
  await dialog.getByText('V3 的变更摘要将改为对照 V1。').waitFor();
  await click(root, '取消');
  assert.equal(deletes.length, 0);
  assert.equal(await selected.locator('option').count(), 3);
  await review(2);
  const middleRow = await (await root.request.get(`/api/releases/${middle.id}`)).json();
  await post(`/releases/${middle.id}/comments`, {
    board: middleRow.items.find((i) => i.kind === 'board').id,
    x: 1,
    y: 1,
    body: '并发标注'
  });
  await click(root, '确认删除');
  await root.getByText('删除影响已变化，请重新核对后确认').waitFor();
  await review(2);
  await dialog.getByText(/及其 1 条标注/).waitFor();
  await click(root, '确认删除');
  await root.getByRole('button', { name: '删除 V2', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await selected.inputValue(), String(last.id));
  await openReviewPanel(root, '版本比较');
  await root.getByLabel('对照版本').waitFor();
  await root.getByRole('button', { name: 'V3，起始版本' }).waitFor();
  assert.equal(await root.getByLabel('对照版本').inputValue(), '');
  await root.getByLabel('对照版本').selectOption(String(first.id));
  await root.getByText('V1 · 变更前').first().waitFor();
  await openReviewPanel(root, '版本比较');
  await review(3);
  await dialog.getByText(/（草稿）/).waitFor();
  await click(root, '确认删除');
  await root.getByText('当前最新版 V1', { exact: false }).waitFor();
  assert.equal(await selected.inputValue(), String(first.id));
  await review(1);
  await dialog.getByText(/这是唯一版本/).waitFor();
  await click(root, '确认删除');
  await root.getByText('此设计文件暂无交付版本。').waitFor();
  assert.equal(new URL(root.url()).searchParams.has('board'), false);
  await root.reload();
  await root.locator('.review-shell').getByText('此设计文件暂无交付版本。').waitFor();
  await returnToCanvas(root);
  await click(root, '登录页.png');
  await root.locator('.review-shell').getByText('此设计文件暂无交付版本。').waitFor();
  await openLegacyImport(root);
  await root.getByLabel('独立设计文件', { exact: true }).setInputFiles(await file('pink'));
  await click(root, '导入为草稿');
  await root.locator('.review-surface').waitFor();
  const draftUrl = new URL(root.url());
  const jobLink = root.getByRole('link', { name: '查看草稿', exact: true });
  assert.equal(
    new URL(await jobLink.getAttribute('href'), draftUrl).searchParams.get('version'),
    draftUrl.searchParams.get('version')
  );
  await jobLink.click();
  await root.locator('.review-surface').waitFor();
  for (const key of ['project', 'doc', 'version', 'board'])
    assert.equal(new URL(root.url()).searchParams.get(key), draftUrl.searchParams.get(key));
  await openReviewPanel(root, '源稿与素材');
  await root.getByText('当前最新版 V1', { exact: false }).waitFor();
  const sourceId = Number(await selected.inputValue());
  const confirm = (id) => post(`/releases/${id}/confirm`, {});
  await post(`/releases/${sourceId}/confirm`, { note: '删除后继续交付' });
  const purple = await upload('purple', { doc: first.doc, id: sourceId });
  await confirm(purple.id);
  await root.reload();
  await selected.selectOption(String(sourceId));
  await openReviewPanel(root, '源稿与素材');
  await root.reload();
  await root.getByText(/历史版本 V1/).waitFor();
  await root.locator('.asset-card').first().waitFor();
  assert.equal(await root.getByRole('button', { name: /复制.*为草稿/ }).count(), 0);
  await openLegacyImport(root);
  await dialog.getByLabel('独立设计文件', { exact: true }).setInputFiles(await file('coral'));
  await click(root, '导入为草稿');
  await root.locator('.review-surface').waitFor();
  await openReviewPanel(root, '源稿与素材');
  await root.getByText('源自 V1').waitFor();
  const imported = await (
    await root.request.get(`/api/releases/${await selected.inputValue()}`)
  ).json();
  const source = await (await root.request.get(`/api/releases/${sourceId}`)).json();
  assert.notDeepEqual(imported.items, source.items);
  assert.equal(imported.number, 3);
  assert.equal(imported.confirmed, null);
  await openLegacyImport(root, 'draft');
  assert.equal(await dialog.getByLabel('版本说明').count(), 0);
  await dialog.getByLabel('独立设计文件', { exact: true }).setInputFiles(await file('orange'));
  const refreshed = root.waitForResponse(
    async (response) =>
      response.url().endsWith(`/api/releases/${imported.id}`) &&
      response.ok() &&
      (await response.json()).revision > imported.revision
  );
  await click(root, '保存 V3 草稿');
  const edited = await (await refreshed).json();
  await openReviewPanel(root, '源稿与素材');
  assert.equal(await selected.inputValue(), String(imported.id));
  assert.equal(edited.parentNumber, source.number);
  assert.equal(edited.number, 3);
  const sourceAsset = source.items.find((i) => i.kind === 'source');
  const download = async (id) =>
    (await root.request.get(`/api/releases/${id}/assets/${sourceAsset.id}/file`)).body();
  assert.deepEqual(await download(source.id), await paint('pink'));
  assert.deepEqual(await download(edited.id), await paint('orange'));
  const edit = (revision) =>
    root.request.post(`/api/projects/${pid}/import`, {
      multipart: {
        doc: String(first.doc),
        base: String(edited.id),
        head: String(edited.id),
        editDraft: '1',
        revision: String(revision),
        note: '更新草稿说明'
      }
    });
  assert.equal((await edit(0)).status(), 409);
  assert.equal((await edit(edited.revision)).status(), 200);
  assert.equal(
    (
      await root.request.post(`/api/releases/${edited.id}/confirm`, {
        data: { revision: edited.revision }
      })
    ).status(),
    409
  );
  await root.reload();
  await click(root, '确认交付 V3');
  assert.equal(await dialog.getByLabel('版本说明').inputValue(), '更新草稿说明');
  await dialog.getByLabel('版本说明').fill('调整登录页配色');
  await click(root, '确认并发布');
  await root.locator('.release-meta').getByText('调整登录页配色').waitFor();
  await root.locator('.release-meta').getByText('● 已确认交付').waitFor();
  assert.equal((await edit(edited.revision + 1)).status(), 409);
  assert.equal(
    (
      await root.request.post(`/api/releases/${sourceId}/fork`, {
        data: { head: edited.id, note: '旧请求' }
      })
    ).status(),
    404
  );
  await returnToCanvas(root);
  await click(root, '查看项目成员，共 2 人');
  await dialog.locator('.person-line').getByText('root', { exact: true }).waitFor();
  await click(root, '关闭');
  const documentUrl = `/api/documents/${first.doc}`;
  const impact = await root.request.get(documentUrl + '/removal');
  assert.equal(impact.status(), 200);
  const documentImpact = await impact.json();
  assert.equal(documentImpact.id, first.doc);
  assert.equal(documentImpact.versions, 3);
  assert.ok(documentImpact.token);
  const confirmation = { data: { token: documentImpact.token } };
  assert.equal((await artist.request.get(documentUrl + '/removal')).status(), 403);
  assert.equal((await artist.request.delete(documentUrl, confirmation)).status(), 403);
  assert.equal((await root.request.delete(documentUrl, confirmation)).status(), 200);
  assert.equal((await root.request.get(documentUrl + '/removal')).status(), 404);
  await root.reload();
  await root.getByRole('heading', { name: '项目还没有可查看的交付' }).waitFor();
  assert.equal((await root.request.get(`/api/releases/${sourceId}`)).status(), 404);
  assert.equal((await root.request.get(`/api/releases/${imported.id}`)).status(), 404);
  const v1 = await upload('pink', null, null, artist.request);
  assert.ok(v1.doc > first.doc);
  await confirm(v1.id);
  const v2 = await upload('blue', v1);
  await confirm(v2.id);
  const v3 = await upload('green', v2);
  await confirm(v3.id);
  const v4 = await upload('silver', v2, v3);
  await confirm(v4.id);
  const longNote = '调整夜间航线的拐点、描边和低亮度下的识别效果，保留完整的修改说明。'.repeat(3);
  const v5 = await upload('purple', v4, v4, root.request, longNote);
  await confirm(v5.id);
  const v6 = await upload('lime', v3, v5);
  await root.goto(`/?project=${pid}&doc=${v1.doc}&tab=compare`);
  await click(root, '⤢ 展开');
  const node = (name) => root.locator('.branch-rail').getByRole('button', { name });
  const expandedNode = (name) => dialog.getByRole('button', { name });
  for (const note of [
    node('V5，源自 V4').locator('.branch-note'),
    expandedNode('V5，源自 V4').locator('.graph-note')
  ]) {
    assert.equal(await note.textContent(), longNote);
    assert.ok(
      await note.evaluate(
        (el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'
      )
    );
  }
  async function verifyPreview(anchor) {
    await anchor.hover();
    const tip = root.getByRole('tooltip');
    await tip.getByText(longNote, { exact: true }).waitFor();
    await tip.getByText('增加 0', { exact: true }).waitFor();
    await tip.getByText(/^修改 [1-9]/).waitFor();
    await tip.getByText('删除 0', { exact: true }).waitFor();
    await root.mouse.move(0, 0);
    await tip.waitFor({ state: 'hidden' });
  }
  await verifyPreview(expandedNode('V5，源自 V4'));
  const fourth = expandedNode('V4，源自 V2');
  assert.equal(await fourth.locator('strong').textContent(), 'V4');
  assert.equal(await fourth.locator('.branch-confirmed').textContent(), '已确认');
  const box3 = await expandedNode('V3，源自 V2').boundingBox();
  const box4 = await expandedNode('V4，源自 V2').boundingBox();
  assert.equal(box3.x, box4.x);
  assert.ok(box4.y > box3.y);
  assert.equal((await expandedNode('V6，源自 V3').boundingBox()).y, box3.y);
  assert.equal((await expandedNode('V5，源自 V4').boundingBox()).y, box4.y);
  assert.equal(await dialog.locator('.lane-grip').count(), 0);
  assert.equal(await dialog.locator('.lane-divider').count(), 1);
  await click(root, '关闭');
  await root.reload();
  const rail = root.locator('.branch-rail');
  await rail.locator('.lane-start').waitFor();
  await verifyPreview(node('V5，源自 V4'));
  assert.deepEqual(await rail.locator('.branch-title strong').allTextContents(), [
    'V1',
    'V2',
    'V3',
    'V6',
    'V4',
    'V5'
  ]);
  const dots = await rail
    .locator('svg circle:not(.ring)')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('cx')));
  assert.equal(new Set(dots.slice(0, 4)).size, 1);
  assert.ok(dots[4] !== dots[0] && dots[4] === dots[5]);
  assert.equal(await root.getByLabel('交付版本').inputValue(), String(v6.id));
  assert.equal(await root.getByLabel('对照版本').inputValue(), String(v3.id));
  assert.equal(await root.getByRole('button', { name: /导入新版/ }).count(), 0);
  const originalTree = await rail.locator('.branch-tree').elementHandle();
  const originalDetail = await root.locator('.diff-groups').elementHandle();
  const basePath = `**/api/releases/${v2.id}`;
  const resumeBase = Promise.withResolvers();
  await root.route(
    basePath,
    async (route) => {
      await resumeBase.promise;
      await route.continue();
    },
    { times: 1 }
  );
  try {
    await Promise.all([root.waitForRequest(basePath), node('V3，源自 V2').click()]);
    assert.ok(await originalDetail.evaluate((el) => el.isConnected && !!el.querySelector('img')));
    await node('V4，源自 V2').click();
    await root.getByRole('heading', { name: 'V4 交付变更' }).waitFor();
  } finally {
    resumeBase.resolve();
  }
  assert.ok(await originalTree.evaluate((el) => el.isConnected));
  assert.ok(await node('V4，源自 V2').evaluate((el) => el === document.activeElement));
  const pictures = await root
    .locator('.diff-picture img')
    .evaluateAll((imgs) => imgs.map((img) => img.complete && img.naturalWidth > 0));
  assert.ok(pictures.length && pictures.every(Boolean));
  assert.equal(await root.getByRole('button', { name: /导入新版/ }).count(), 0);
  assert.equal(await selected.inputValue(), String(v4.id));
  assert.equal(new URL(root.url()).searchParams.get('version'), String(v4.id));
  const baseline = root.getByLabel('对照版本');
  const previousPicture = await root.locator('.diff-picture img').first().elementHandle();
  const slowPreview = `**/api/releases/${v1.id}/assets/*/preview`;
  const resumePreview = Promise.withResolvers();
  await root.route(slowPreview, async (route) => {
    await resumePreview.promise;
    await route.continue();
  });
  try {
    await Promise.all([root.waitForRequest(slowPreview), baseline.selectOption(String(v1.id))]);
    assert.ok(await previousPicture.evaluate((img) => img.isConnected && img.naturalWidth > 0));
    await root.getByRole('heading', { name: 'V2 · 变更前' }).waitFor();
    await baseline.selectOption(String(v3.id));
    await root.getByRole('heading', { name: 'V3 · 变更前' }).waitFor();
    const finished = root.waitForResponse(slowPreview);
    resumePreview.resolve();
    await (await finished).finished();
    await root.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    );
    assert.equal(await baseline.inputValue(), String(v3.id));
    assert.ok(await root.getByRole('heading', { name: 'V3 · 变更前' }).isVisible());
    assert.ok(
      await root
        .locator('.diff-picture img')
        .first()
        .evaluate((img) => img.naturalWidth > 0)
    );
  } finally {
    resumePreview.resolve();
    await root.unroute(slowPreview);
  }
  await root.reload();
  await node('V4，源自 V2').waitFor();
  assert.equal(await node('V4，源自 V2').getAttribute('aria-current'), 'true');
  assert.equal(await root.getByLabel('对照版本').inputValue(), String(v2.id));
  assert.equal(await root.getByLabel('交付版本').inputValue(), String(v4.id));
  await click(root, '查看 V6 待确认草稿');
  await root.getByRole('button', { name: '确认交付 V6' }).waitFor();
  await confirm(v6.id);
  await root.reload();
  await node('V4，源自 V2').click();
  await root
    .getByText(/历史版本 V4/)
    .first()
    .waitFor();
  await root.getByRole('link', { name: '查看 V4 画板' }).click();
  await root.locator('.review-surface').waitFor();
  assert.equal(new URL(root.url()).searchParams.get('version'), String(v4.id));
  const own = await upload('olive', v6, v6, artist.request);
  const ownPath = `/api/releases/${own.id}`;
  await peer.goto(`/?project=${pid}&doc=${v1.doc}&tab=compare`);
  await click(peer, '更多草稿操作');
  const size = peer.viewportSize();
  async function checkDraftMenu() {
    await peer.waitForFunction(() => {
      const menu = document.querySelector('#draft-actions:popover-open')?.getBoundingClientRect();
      const trigger = document.querySelector('.release-more').getBoundingClientRect();
      return (
        menu &&
        Math.abs(menu.right - trigger.right) < 2 &&
        Math.abs(menu.top - trigger.bottom - 6) < 2
      );
    });
  }
  await checkDraftMenu();
  await peer.setViewportSize({ width: 720, height: size.height });
  await peer.evaluate(() => window.scrollBy(0, 30));
  await checkDraftMenu();
  await peer.setViewportSize(size);
  await click(peer, '删除 V7 草稿');
  await click(peer, '确认删除');
  await peer.getByText(/当前最新版 V6/).waitFor();
  assert.equal((await root.request.get(ownPath)).status(), 404);
  assert.equal((await artist.request.get(`/api/releases/${v6.id}/removal`)).status(), 403);
  assert.equal(await peer.getByRole('button', { name: '删除 V6 草稿' }).count(), 0);
  const branchRemoval = await (await root.request.get(`/api/releases/${v3.id}/removal`)).json();
  assert.equal(
    (
      await root.request.delete(`/api/releases/${v3.id}`, { data: { token: branchRemoval.token } })
    ).status(),
    200
  );
  await root.goto(`/?project=${pid}&doc=${v1.doc}&tab=release`);
  await click(root, '⤢ 展开');
  const grip = (start) => dialog.getByRole('button', { name: `拖动分支（起点 V${start}）` });
  await grip(6).dragTo(grip(1));
  assert.ok((await grip(6).boundingBox()).y < (await grip(1).boundingBox()).y);
  await click(root, '关闭');
  await root.reload();
  await click(root, '⤢ 展开');
  assert.ok((await grip(6).boundingBox()).y < (await grip(1).boundingBox()).y);
  await click(root, '关闭');
  for (const [color, newGroup] of [
    ['cyan', true],
    ['gold', false]
  ]) {
    await openLegacyImport(root, 'new');
    await dialog
      .getByLabel('所属分组')
      .selectOption({ label: newGroup ? '＋ 新建分组' : '登录流程' });
    if (newGroup) await dialog.getByLabel('新分组名称').fill('登录流程');
    await dialog
      .getByLabel('独立设计文件', { exact: true })
      .setInputFiles({ ...(await file(color)), name: color + '.png' });
    await click(root, '导入为草稿');
    await root.locator('.review-surface').waitFor();
    await returnToCanvas(root);
    await click(root, '登录流程');
    await root
      .locator('.file-group')
      .filter({ hasText: '登录流程' })
      .getByRole('button', { name: '选择画板 ' + color + '.png', exact: true })
      .waitFor();
  }
  const ownDoc = await upload('navy', null, null, artist.request);
  const docs = await (await root.request.get(`/api/projects/${pid}/documents`)).json();
  assert.deepEqual(
    docs.map((d) => [d.creatorName, d.creatorNumber]),
    [
      ['root', 2],
      ['另一名称的管理员', 3],
      ['另一名称的管理员', 2],
      ['root', 1]
    ]
  );
  await peer.goto(`/?project=${pid}&doc=${ownDoc.doc}`);
  await confirm(ownDoc.id);
  const ownReview = await (await artist.request.get(`/api/releases/${ownDoc.id}/removal`)).json();
  assert.equal(ownReview.confirmed, true);
  assert.equal(
    (
      await artist.request.delete(`/api/releases/${ownDoc.id}`, {
        data: { token: ownReview.token }
      })
    ).status(),
    200
  );
  await peer.reload();
  await returnToCanvas(peer);
  await click(peer, '未分组');
  await peer
    .locator('.file-line')
    .getByRole('button', { name: '删除文件 登录页.png · #2 · root', exact: true })
    .click();
  await peer
    .getByRole('dialog')
    .getByText(/0 个交付版本/)
    .waitFor();
  const [removedDoc] = await Promise.all([
    peer.waitForResponse(
      (response) =>
        response.request().method() === 'DELETE' &&
        new URL(response.url()).pathname === `/api/documents/${ownDoc.doc}`
    ),
    click(peer, '确认删除文件')
  ]);
  assert.equal(removedDoc.status(), 200);
  await peer.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal((await root.request.get(`/api/documents/${ownDoc.doc}/removal`)).status(), 404);
  assert.equal((await root.request.get(`/api/releases/${ownDoc.id}`)).status(), 404);
  await peer.goto('/');
  await peer.locator('.library-card').first().waitFor();
  assert.equal(await peer.locator('.project-remove').count(), 0);
  await root.goto('/');
  await root.getByRole('button', { name: /查看项目成员/ }).click();
  await dialog.locator('.admin-badge', { hasText: '管理员' }).waitFor();
  await click(root, '关闭');
  const deleteProject = async () => {
    await click(root, '项目操作 浏览器隔离项目');
    await click(root, '删除项目 浏览器隔离项目');
  };
  await deleteProject();
  await click(root, '继续删除');
  const permanently = dialog.getByRole('button', { name: '永久删除项目' });
  await dialog.getByLabel('输入完整项目名称').fill('浏览器');
  assert.equal(await permanently.isEnabled(), false);
  await click(root, '取消');
  await deleteProject();
  await click(root, '继续删除');
  await dialog.getByLabel('输入完整项目名称').fill('浏览器隔离项目');
  await permanently.click();
  await root.getByRole('heading', { name: '暂无可访问的项目' }).waitFor();
  assert.deepEqual(errors, []);
});
