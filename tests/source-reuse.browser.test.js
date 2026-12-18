import { openReviewPanel } from './canvas-sidebar.js';
import { openLegacyImport } from './legacy-upload.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate';
import { writePsdBuffer } from 'ag-psd';
import { service } from './service.js';

test('PSD 和 PSB 计数、旧版解析复用、浏览器按内容差量传输', async (t) => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'psb-reuse-'));
  const server = service(dir);
  await server.start();
  t.after(server.stop);
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const ctx = await browser.newContext({ baseURL: server.url });
  const post = async (url, options) => {
    const r = await ctx.request.post('/api' + url, options);
    assert.ok(r.ok(), await r.text());
    return r.json();
  };
  await post('/setup', { data: { name: 'test', password: '123' } });
  const { id } = await post('/projects', { data: { name: 'ParkingLoop' } });
  const project = `/projects/${id}`,
    endpoint = project + '/import';
  const width = 1850,
    height = 1750,
    data = randomBytes(4 * width * height);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const model = { width, height, imageData: { width, height, data }, children: [] };
  const psb = writePsdBuffer(model, { psb: true });
  const first = await post(endpoint, {
    multipart: {
      source: { name: 'HOME_1.psb', mimeType: 'application/octet-stream', buffer: psb },
      note: '初版',
      format: 'image'
    }
  });
  assert.equal(first.reusedParse, false);
  await post(`/releases/${first.id}/confirm`, { data: {} });
  const tiny = writePsdBuffer({
    width: 1,
    height: 1,
    imageData: { width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 255) },
    children: [
      {
        id: 50,
        name: '-h-主图标',
        imageData: { width: 1, height: 1, data: Uint8Array.of(30, 80, 90, 255) }
      },
      {
        id: 51,
        name: '-h-备用图标',
        hidden: true,
        imageData: { width: 1, height: 1, data: Uint8Array.of(200, 70, 20, 255) }
      },
      {
        id: 52,
        name: '隐藏装饰',
        hidden: true,
        imageData: { width: 1, height: 1, data: Uint8Array.of(80, 100, 20, 255) }
      }
    ]
  });
  const hiddenDraft = await post(endpoint, {
    multipart: {
      source: { name: '商城.PSD', mimeType: 'application/octet-stream', buffer: tiny },
      note: '初版',
      format: 'image'
    }
  });
  const db = new DatabaseSync(path.join(dir, 'studio.sqlite'));
  db.prepare('DELETE FROM standalone_parses WHERE release=?').run(first.id);
  db.close();
  const page = await ctx.newPage();
  await page.goto(`/?project=${id}&doc=${hiddenDraft.doc}`);
  await openReviewPanel(page, '检查与编辑');
  const eye = page.getByRole('button', { name: '预览隐藏图层 备用图标' });
  async function checkUnity(shown) {
    const url = await page.getByRole('link', { name: '导出 Unity 布局' }).getAttribute('href');
    const response = await ctx.request.get(url);
    assert.ok(response.ok());
    const zip = unzipSync(await response.body());
    const { elements } = JSON.parse(strFromU8(zip['manifest.json']));
    const matches = elements.filter((e) => e.name === '备用图标');
    assert.equal(matches.length, Number(shown));
    if (shown) {
      assert.equal(matches[0].hidden, false);
      const pixels = await sharp(Buffer.from(zip[matches[0].sprite]))
        .ensureAlpha()
        .raw()
        .toBuffer();
      assert.deepEqual([...pixels], [200, 70, 20, 255]);
    }
  }
  await checkUnity(false);
  const plainEye = page.getByRole('button', { name: '预览隐藏图层 隐藏装饰' });
  await plainEye.click();
  await page.locator('.layer-previews img').evaluate((img) => img.decode());
  const layout = await ctx.request.get(
    await page.getByRole('link', { name: '导出 Unity 布局' }).getAttribute('href')
  );
  const plainExport = unzipSync(await layout.body());
  const decoration = JSON.parse(strFromU8(plainExport['manifest.json'])).elements.find(
    (e) => e.name === '隐藏装饰'
  );
  assert.deepEqual(
    [...(await sharp(Buffer.from(plainExport[decoration.sprite])).ensureAlpha().raw().toBuffer())],
    [80, 100, 20, 255]
  );
  await plainEye.click();
  await eye.click();
  await page.locator('.layer-previews img').waitFor();
  assert.equal(await eye.getAttribute('aria-pressed'), 'true');
  await checkUnity(true);
  await eye.click();
  assert.equal(await page.locator('.layer-previews img').count(), 0);
  await checkUnity(false);
  await openReviewPanel(page, '源稿与素材');
  assert.equal(await page.getByLabel('切图筛选').inputValue(), 'all');
  assert.equal(
    await page.locator('.asset-grid .asset-card').filter({ hasText: '隐藏装饰' }).count(),
    0
  );
  for (const name of ['主图标', '备用图标'])
    await page.locator('.asset-card').getByRole('heading', { name, exact: true }).waitFor();
  const hiddenCard = page.locator('.asset-card').filter({ hasText: '备用图标' });
  await hiddenCard.getByText('图层隐藏').waitFor();
  assert.equal(await hiddenCard.getByRole('checkbox').count(), 0);
  assert.equal(await hiddenCard.getByRole('link', { name: '下载' }).count(), 0);
  const boardHeading = page.locator('.slice-board-heading').first();
  const pick = page.locator('.asset-grid input[type=checkbox]').first();
  await pick.check();
  await boardHeading.click();
  await hiddenCard.waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: '下载所选 1 张' }).waitFor();
  await boardHeading.press('Enter');
  await hiddenCard.waitFor();
  assert.ok(await pick.isChecked());
  await boardHeading.click();
  await openReviewPanel(page, '检查与编辑');
  await openReviewPanel(page, '源稿与素材');
  await boardHeading.waitFor();
  assert.equal(await boardHeading.evaluate((heading) => heading.parentElement.open), false);
  const search = page.getByRole('searchbox', { name: '搜索切图、画板或图层编号' });
  const toolbar = page.locator('.asset-heading');
  for (const width of [1200, 700, 500, 320]) {
    const layout = await toolbar.evaluate((header, width) => {
      header.style.width = `${width}px`;
      const controls = [...header.querySelectorAll('input, select, a.button')];
      const boxes = controls.map((control) => control.getBoundingClientRect());
      return {
        rows: boxes.map((box) => Math.round(box.top - boxes[0].top)),
        fits: header.scrollWidth <= width,
        textInset: parseFloat(getComputedStyle(controls[0]).paddingLeft)
      };
    }, width);
    assert.ok(layout.fits && layout.textInset >= 32);
    if (width >= 700) assert.deepEqual(layout.rows, [0, 0, 0, 0]);
    else {
      assert.ok(layout.rows[1] > 0);
      assert.equal(layout.rows[1], layout.rows[2]);
      assert.equal(layout.rows[3] === layout.rows[2], width === 500);
    }
  }
  await toolbar.evaluate((header) => header.style.removeProperty('width'));
  await search.fill('备用');
  assert.equal(await page.locator('.asset-grid .asset-card').count(), 1);
  await hiddenCard.waitFor();
  assert.equal(await page.locator('.asset-controls a.primary:visible').count(), 0);
  await search.fill('不存在的图标');
  await page.getByText('未找到匹配的切图，请更换关键词。').waitFor();
  await search.fill('');
  assert.equal(await boardHeading.evaluate((heading) => heading.parentElement.open), false);
  await boardHeading.click();
  const entries = await page.locator('.asset-grid .asset-card').evaluateAll((cards) => {
    cards[0].querySelector('h3').textContent = '长标题'.repeat(12);
    return cards.map((card) =>
      ['h3', '.asset-meta', 'small', '.mono', '.asset-tools'].map(
        (selector) => card.querySelector(selector)?.getBoundingClientRect().top
      )
    );
  });
  assert.deepEqual(entries[0], entries[1]);
  const file = path.join(dir, 'HOME_1.psb');
  const unused = await post(endpoint + '/jobs', { data: { name: '上次未发送.psb', note: '测试' } });
  assert.ok(
    !(await (await ctx.request.get('/api/import-jobs')).json()).some((job) => job.id === unused.id)
  );
  async function failedTransfer() {
    const ticket = await post(endpoint + '/jobs', { data: { name: '商城.psd', note: '中断测试' } });
    const response = await ctx.request.post(`/transfer/${ticket.id}/upload`, {
      headers: { 'X-Upload-Ticket': ticket.token },
      multipart: { note: '缺少设计稿' }
    });
    assert.equal(response.status(), 400);
    return ticket.id;
  }
  const failedId = await failedTransfer();
  await page.goto('/');
  const failedCard = page.locator('.import-job').filter({ hasText: '商城.psd' });
  await failedCard.getByRole('button', { name: '收起任务' }).click();
  await failedCard.waitFor({ state: 'detached' });
  const nextFailedId = await failedTransfer();
  await failedCard.waitFor();
  const ids = (await (await ctx.request.get('/api/import-jobs')).json()).map((job) => job.id);
  assert.ok(!ids.includes(failedId) && ids.includes(nextFailedId));
  await failedCard.getByRole('button', { name: '收起任务' }).click();
  await failedCard.waitFor({ state: 'detached' });
  async function submit(bytes) {
    await fs.writeFile(file, bytes);
    await page.goto(`/?project=${id}&doc=${first.doc}`);
    await openLegacyImport(page);
    const download = page
      .locator('dialog .dialog-head')
      .getByRole('link', { name: '下载 Photoshop 插件' });
    assert.ok(await download.isVisible());
    const title = await page.locator('dialog .dialog-head h2').boundingBox();
    const link = await download.boundingBox();
    assert.ok(link.x >= title.x + title.width && link.y < title.y + title.height);
    assert.match(await download.getAttribute('href'), /GameUI-Delivery\.zip$/);
    await page.getByLabel('独立设计文件').setInputFiles(file);
    assert.equal(await page.getByLabel('版本说明').count(), 0);
    const started = performance.now();
    const response = page.waitForResponse(
      (r) => r.url().includes('/transfer/') && r.url().endsWith('/upload'),
      { timeout: 30000 }
    );
    const basisRequest = new Promise((resolve) =>
      page.route('**/import/basis', resolve, { times: 1 })
    );
    await page.getByRole('button', { name: '导入为草稿', exact: true }).click();
    const route = await basisRequest;
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(
      await page.locator('.import-job').filter({ hasText: '正在查找项目已有源稿' }).count(),
      1
    );
    const warning = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await warning;
    assert.equal(dialog.type(), 'beforeunload');
    await dialog.dismiss();
    await route.continue();
    const r = await response;
    assert.ok(r.ok(), await r.text());
    const length = Number(await r.request().headerValue('content-length'));
    assert.ok(length > 0);
    const { job } = await r.json();
    await page.waitForFunction(() =>
      window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    );
    // Close the submitting page as soon as the transfer is acknowledged.
    await page.goto('about:blank');
    for (let i = 0; i < 120; i++) {
      const jobs = await (await ctx.request.get('/api/import-jobs')).json();
      const task = jobs.find((j) => j.id === job);
      assert.notEqual(task?.phase, 'error', task?.error);
      if (task?.phase === 'done') {
        assert.equal(task.progress, 100);
        t.diagnostic(
          `源稿 ${bytes.length} B，导入请求 ${length} B，${Math.round(performance.now() - started)} ms`
        );
        return { result: task.result, length };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    assert.fail('等待后台解析超时');
  }
  const same = await submit(psb);
  assert.equal(same.result.id, first.id);
  assert.equal(same.result.reusedParse, true);
  assert.ok(same.length < 8192);
  const changed = Buffer.from(psb);
  changed[changed.length - 3] ^= 1;
  const diff = await submit(changed);
  assert.equal(diff.result.reusedParse, false);
  assert.notEqual(diff.result.id, first.id);
  assert.ok(diff.length < changed.length / 5);
  const row = await (await ctx.request.get(`/api/releases/${diff.result.id}`)).json();
  const source = row.items.find((i) => i.kind === 'source');
  assert.deepEqual(
    await (await ctx.request.get(`/api/releases/${row.id}/assets/${source.id}/file`)).body(),
    changed
  );
  assert.equal((await (await ctx.request.get('/api' + project + '/stats')).json()).psds, 2);
  const other = await post('/projects', { data: { name: '其他项目' } });
  assert.equal(
    (
      await ctx.request.post(`/api/projects/${other.id}/import/basis`, { data: { base: first.id } })
    ).status(),
    404
  );
  const group = await post(project + '/groups', { data: { name: '新起点' } });
  const usage = async () => (await ctx.request.get('/api/admin/storage')).json();
  const before = await usage();
  const original = { name: 'HOME_1.psb', mimeType: 'application/octet-stream', buffer: psb };
  const copy = await post(endpoint, {
    multipart: { groupId: String(group.id), source: original, format: 'image' }
  });
  assert.notEqual(copy.doc, first.doc);
  assert.equal(copy.number, 1);
  assert.equal(
    (
      await post(endpoint, {
        multipart: { groupId: String(group.id), source: original, format: 'image' }
      })
    ).doc,
    copy.doc
  );
  await post(`/projects/${other.id}/import`, { multipart: { source: original, format: 'image' } });
  const after = await usage();
  assert.equal(after.projectBytes, before.projectBytes);
  assert.ok(after.projects.find((p) => p.id === other.id).bytes > 0);
  assert.equal(after.projectBytes + after.free + after.other, after.total);
  await post(endpoint, {
    multipart: {
      doc: String(copy.doc),
      base: String(copy.id),
      editDraft: '1',
      source: { ...original, buffer: changed },
      format: 'image'
    }
  });
  const originalRow = await (await ctx.request.get(`/api/releases/${first.id}`)).json();
  const originalAsset = originalRow.items.find((i) => i.kind === 'source');
  const originalUrl = `/api/releases/${first.id}/assets/${originalAsset.id}/file`;
  assert.deepEqual(await (await ctx.request.get(originalUrl)).body(), psb);
  const removal = await (await ctx.request.get(`/api/documents/${copy.doc}/removal`)).json();
  assert.ok(
    (
      await ctx.request.delete(`/api/documents/${copy.doc}`, { data: { token: removal.token } })
    ).ok()
  );
  assert.deepEqual(await (await ctx.request.get(originalUrl)).body(), psb);
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: '工作台导航' });
  const tabs = ['项目库', '设置', '数据大屏', '信箱', 'PS 插件下载'];
  const current = nav.locator('[aria-current="page"]');
  await current.waitFor();
  assert.deepEqual(await nav.locator(':scope > *').allTextContents(), tabs);
  for (const label of ['数据大屏', '设置', '项目库', '数据大屏']) {
    await nav.getByRole('button', { name: label, exact: true }).click();
    await current.filter({ hasText: label }).waitFor();
    assert.deepEqual(await nav.locator(':scope > *').allTextContents(), tabs);
  }
  await page.getByRole('heading', { name: '各项目存储占比' }).waitFor();
  await page.getByText('服务器内文件', { exact: true }).waitFor();
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#478564' } })
    .png()
    .toBuffer();
  const partialZip = zipSync({
    'icon-0.png': png,
    'icon-1.png': png,
    'manifest.json': strToU8(
      JSON.stringify({
        kind: 'gameui-photoshop-delivery',
        schemaVersion: 2,
        scope: 'layers',
        document: '局部预览.psd',
        documentId: 'partial',
        artboards: ['首页', '商城'].map((name, index) => ({
          id: String(index + 1),
          name,
          width: 100,
          height: 200,
          slices: [
            {
              layerId: index + 30,
              name: name + '图标',
              mode: 'tight',
              marked: true,
              file: `icon-${index}.png`,
              x: 11,
              y: 50,
              width: 2,
              height: 2
            }
          ]
        }))
      })
    )
  });
  const partial = await post(endpoint, {
    multipart: {
      archive: { name: 'partial.zip', mimeType: 'application/zip', buffer: Buffer.from(partialZip) }
    }
  });
  // Exercise a release created before board dimensions were copied into slice records.
  const legacyDb = new DatabaseSync(path.join(dir, 'studio.sqlite'));
  const savedItems = JSON.parse(
    legacyDb.prepare('SELECT items FROM releases WHERE id=?').get(partial.id).items
  );
  for (const item of savedItems) {
    delete item.boardWidth;
    delete item.boardHeight;
  }
  legacyDb
    .prepare('UPDATE releases SET items=? WHERE id=?')
    .run(JSON.stringify(savedItems), partial.id);
  legacyDb.close();
  await page.goto(`/?project=${id}&doc=${partial.doc}&tab=board`);
  for (const name of ['首页', '商城']) {
    await page.locator('.review-tree').getByRole('button', { name, exact: true }).click();
    const img = page.locator('.partial-board .layer-previews').getByAltText(name + '图标');
    const position = await img.evaluate(async (node) => {
      await node.decode();
      return [node.style.left, node.style.top, node.style.width, node.style.height];
    });
    assert.deepEqual(position, ['11%', '25%', '2%', '1%']);
    await page.locator('.review-comments[data-count="0"]').waitFor({ state: 'attached' });
    if (name === '首页') {
      await page.getByRole('button', { name: '添加评论 (N)', exact: true }).click();
      await page.locator('.surface').click({ position: { x: 20, y: 20 } });
      await page.getByRole('textbox', { name: '评论内容' }).fill('首页图标稍微上移');
      await page.getByRole('button', { name: '发送评论' }).click();
      await page
        .locator('.comment-bubble')
        .getByText('首页图标稍微上移', { exact: true })
        .waitFor();
    } else {
      await openReviewPanel(page, '检查与编辑');
      await page.getByRole('button', { name: '紧贴切图 · 商城图标' }).click();
      await page.locator('.slice-editor input[name="width"]').fill('4');
      await page.locator('.slice-editor input[name="x"]').fill('1');
      await page.getByRole('button', { name: '保存切图' }).click();
      await page.waitForFunction(
        () => document.querySelector('.layer-previews img')?.style.width === '4%'
      );
    }
  }
  const partialBoard = new URL(page.url()).searchParams.get('board');
  assert.match(partialBoard, /^slices:/);
  await page.reload();
  await page.locator('.partial-board .layer-previews').getByAltText('商城图标').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('board'), partialBoard);
  await page.locator('.review-tree').getByRole('button', { name: '首页', exact: true }).click();
  await openReviewPanel(page, '评论列表');
  await page.getByText('首页图标稍微上移', { exact: true }).waitFor();
  for (const scope of ['layers', 'full']) {
    const name = `预览-${scope}.psd`;
    const body = zipSync({
      'home.png': png,
      'manifest.json': strToU8(
        JSON.stringify({
          kind: 'gameui-photoshop-delivery',
          schemaVersion: 2,
          scope,
          document: name,
          documentId: scope,
          coordinateSpace: 'document-pixels-to-artboard',
          artboards: [
            { id: '3', name: 'home', width: 2, height: 2, preview: 'home.png', slices: [] }
          ]
        })
      )
    });
    const draft = await post(endpoint, {
      multipart: {
        archive: { name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(body) }
      }
    });
    await page.goto(`/?project=${id}&doc=${draft.doc}&tab=assets`);
    async function checkCover(frame) {
      if (scope === 'full')
        await frame.getByRole('img', { name: 'home' }).evaluate((img) => img.decode());
      else {
        await frame.getByText('ZIP', { exact: true }).waitFor();
        assert.equal(await frame.locator('img').count(), 0);
        assert.equal(
          await frame.evaluate((node) => getComputedStyle(node).backgroundImage),
          'none'
        );
      }
    }
    await checkCover(page.locator('.asset-source .asset-preview'));
    await openReviewPanel(page, '版本比较');
    const group = page
      .locator('.diff-group')
      .filter({ has: page.locator('summary strong', { hasText: '交付源稿' }) });
    await group.locator(':scope > summary').click();
    await group.locator('.diff-asset summary').click();
    await checkCover(group.locator('.diff-asset .diff-frame').last());
    assert.equal(await page.getByText('画板 undefined').count(), 0);
  }
  const bounds = { x: 0, y: 0, width: 2, height: 2, hidden: true };
  const layers = [
    { ...bounds, layerId: 10, name: '宝箱', type: 'group' },
    { ...bounds, layerId: 11, parentId: 10, name: '箱体', type: 'group' },
    { ...bounds, layerId: 12, parentId: 11, name: '金边' },
    { ...bounds, layerId: 13, parentId: 10, name: '备用装饰', type: 'group' },
    { ...bounds, layerId: 14, parentId: 13, name: '装饰图案' }
  ];
  const slices = [layers[0], layers[3]].map((layer) => ({
    ...layer,
    marked: true,
    mode: 'frame',
    file: `${layer.layerId}.png`
  }));
  const archive = zipSync({
    'board.png': png,
    '10.png': png,
    '13.png': png,
    'manifest.json': strToU8(
      JSON.stringify({
        kind: 'gameui-photoshop-delivery',
        schemaVersion: 2,
        scope: 'full',
        document: '组预览.psd',
        documentId: 'group-preview',
        artboards: [
          { id: '1', name: '画板', width: 2, height: 2, preview: 'board.png', layers, slices }
        ]
      })
    )
  });
  const grouped = await post(endpoint, {
    multipart: {
      archive: {
        name: '组预览.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(archive)
      }
    }
  });
  await page.goto(`/?project=${id}&doc=${grouped.doc}`);
  await openReviewPanel(page, '检查与编辑');
  await page.getByRole('button', { name: '展开 宝箱', exact: true }).click();
  const groupEye = (name) => page.getByRole('button', { name: `预览隐藏图层 ${name}` });
  assert.deepEqual(await page.locator('.layer-name').allTextContents(), [
    '宝箱',
    '箱体',
    '金边',
    '备用装饰',
    '装饰图案'
  ]);
  await groupEye('宝箱').click();
  await page.locator('.layer-previews img').waitFor();
  const unityPath = await page.locator('.unity-export').getAttribute('href');
  const groupZip = unzipSync(await (await ctx.request.get(unityPath)).body());
  assert.deepEqual(
    JSON.parse(strFromU8(groupZip['manifest.json'])).elements.map((item) => item.name),
    ['宝箱']
  );
  await groupEye('备用装饰').click();
  await page.locator('.layer-previews img').nth(1).waitFor();
  await groupEye('宝箱').click();
  assert.deepEqual(
    await page.locator('.layer-previews img').evaluateAll((imgs) => imgs.map((img) => img.alt)),
    ['备用装饰']
  );
  await groupEye('备用装饰').click();
  assert.equal(await page.locator('.layer-previews img').count(), 0);

  const single = {
    layerId: 21,
    name: '加号',
    marked: true,
    x: 0,
    y: 0,
    width: 2,
    height: 2,
    mode: 'frame',
    file: '21.png'
  };
  const oneLayer = await post(endpoint, {
    multipart: {
      archive: {
        name: '单张.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(
          zipSync({
            '21.png': png,
            'manifest.json': strToU8(
              JSON.stringify({
                kind: 'gameui-photoshop-delivery',
                schemaVersion: 2,
                documentId: 'single',
                document: '单张.psd',
                scope: 'layers',
                artboards: [{ id: '11', name: '主页', width: 1600, height: 1200, slices: [single] }]
              })
            )
          })
        )
      }
    }
  });
  await page.goto(`/?project=${id}&doc=${oneLayer.doc}&tab=assets`);
  await page.getByRole('heading', { name: '主页', exact: true }).waitFor();
  const card = page
    .locator('.asset-card')
    .filter({ has: page.getByRole('heading', { name: '加号' }) });
  await card.getByRole('button', { name: '编辑切图' }).click();
  await page.locator('.layer-details').getByRole('heading', { name: '编辑切图 · 加号' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('board'), 'slices:11');
  assert.equal(await page.locator('.layer-row[aria-pressed="true"]').innerText(), '加号');

  // Model a legacy delivery containing only its original attachment in this isolated database.
  const sourceOnly = new DatabaseSync(path.join(dir, 'studio.sqlite'));
  try {
    sourceOnly
      .prepare('UPDATE releases SET items=? WHERE id=?')
      .run(JSON.stringify([originalAsset]), first.id);
  } finally {
    sourceOnly.close();
  }
  await page.goto(`/?project=${id}&doc=${first.doc}&board=123456&version=${first.id}`);
  await page.locator('.review-shell').getByText('此版本没有画板预览。').waitFor();
  assert.equal(new URL(page.url()).searchParams.has('board'), false);
  const attachment = page.locator('.asset-source').getByRole('link', { name: '下载', exact: true });
  assert.deepEqual(
    await (await ctx.request.get(await attachment.getAttribute('href'))).body(),
    psb
  );
  await openReviewPanel(page, '版本比较');
  await page.getByRole('heading', { name: 'V1 交付变更' }).waitFor();
  await page.goBack();
  await attachment.waitFor();
  await page.goto(`/?project=${id}&doc=${first.doc}&version=${diff.result.id}`);
  await page.getByRole('button', { name: '历史版本', exact: true }).click();
  await page
    .locator('.review-history')
    .getByRole('button', { name: /^V1，起始版本/ })
    .click();
  await page.getByRole('heading', { name: 'V1 交付变更' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.has('board'), false);
  await openReviewPanel(page, '源稿与素材');
  await attachment.waitFor();
});
