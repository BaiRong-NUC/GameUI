import { uploadLegacy } from './legacy-upload.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { fixture } from './fixture.js';
import { openCanvasBoard, openReviewPanel, returnToCanvas } from './canvas-sidebar.js';

export async function checkIntegratedDelivery({ admin, member, dir, click, chooseProject, shot }) {
  await checkProjectAccess({ admin, member, click, chooseProject, shot });
  const { shared, expected } = await publishFourVersions({ admin, dir, click });
  await checkCanvas({ admin, member, click, shot });
  await removeMiddleVersion({ admin, member, click, shot });
  await checkDownloads({ member, click, dir, shot, shared, expected });
}

async function checkProjectAccess({ admin, member, click, chooseProject, shot }) {
  await click(admin, '关闭');
  await returnToCanvas(member);
  await click(member, '返回项目库');
  await click(member, '清空搜索');
  const choices = member.locator('.project-choice');
  await choices.first().waitFor();
  assert.deepEqual(await choices.allTextContents(), ['项目 A', '项目 B']);
  await click(member, '项目操作 项目 B');
  await click(member, '置顶 项目 B');
  await click(member, '项目操作 项目 B');
  await member.getByRole('button', { name: '取消置顶 项目 B' }).waitFor();
  await member.keyboard.press('Escape');
  await member.getByLabel('项目排序').selectOption('recent');
  assert.deepEqual(await choices.allTextContents(), ['项目 B', '项目 A']);
  await shot(member, '11-pinned-projects');
  await member.getByLabel('搜索项目名称').fill(' B');
  assert.deepEqual(await choices.allTextContents(), ['项目 B']);

  // Revoke the pinned project while the member's picker is still open.
  await chooseProject(admin, '项目 B');
  await click(admin, '设置');
  await click(admin, '移出项目');
  const removal = admin.getByRole('dialog', { name: '移出项目成员' });
  await removal.getByText('远山', { exact: true }).waitFor();
  await removal.getByText(/项目 B/).waitFor();
  await removal.getByRole('button', { name: '取消' }).click();
  await admin.getByLabel('远山的项目角色').waitFor();
  await click(admin, '移出项目');
  await removal.getByRole('button', { name: '确认移出' }).click();
  await admin.getByLabel('远山的项目角色').waitFor({ state: 'detached' });
  await member.getByText('没有匹配的项目').waitFor();
  await click(member, '清空搜索');
  assert.deepEqual(await choices.allTextContents(), ['项目 A']);
  await shot(member, '12-access-revoked');
  await member.getByRole('button', { name: '项目 A', exact: true }).dblclick();
  await member.getByText('远山 · 研发', { exact: true }).waitFor();
  await admin.getByText('添加已有账号', { exact: true }).click();
  await admin.getByLabel('账号名称或前缀').fill('远山');
  await click(admin, '查找账号');
  await admin.getByLabel('选择账号').selectOption({ label: '远山' });
  await admin.getByLabel('分配角色').selectOption('viewer');
  await click(admin, '添加到项目');
  await admin.getByLabel('远山的项目角色').waitFor();
  await click(admin, '返回项目');
  await chooseProject(admin, '项目 A');
}

async function publishFourVersions({ admin, dir, click }) {
  // V2 introduces the shared slice. V3 changes another slice, which V4 reverts.
  const files = await fixture(dir);
  const archive = unzipSync(await fs.readFile(files.v2));
  const manifestPath = Object.keys(archive).find((name) => name.endsWith('manifest.json'));
  const prefix = manifestPath.slice(0, -'manifest.json'.length);
  const manifest = JSON.parse(strFromU8(archive[manifestPath]).replace(/^\uFEFF/, ''));
  const [shared, other] = manifest.artboards.flatMap((board) => board.slices);
  const expected = Buffer.from(archive[prefix + shared.file]);
  archive[prefix + other.file] = await sharp(archive[prefix + other.file])
    .negate()
    .png()
    .toBuffer();
  const v3 = path.join(dir, 'V3.zip');
  await fs.writeFile(v3, zipSync(archive));
  for (const [index, zip] of [files.v1, files.v2, v3, files.v2].entries()) {
    const first = index === 0;
    await uploadLegacy(admin, first, zip);
    if (!first) {
      const dialog = admin.getByRole('dialog');
      await dialog.getByRole('heading', { name: '核对画板更新范围' }).waitFor();
      const full = dialog.getByRole('radio', { name: '完整替换' });
      if (await full.count()) await full.check();
      await click(admin, '确认保存草稿');
    }
    await admin
      .locator('.review-board-name')
      .filter({ hasText: `版本${index + 1}` })
      .waitFor();
    await openReviewPanel(admin, '历史版本');
    await click(admin, `确认交付 V${index + 1}`);
    await admin
      .getByRole('dialog')
      .getByRole('textbox', { name: '版本说明' })
      .fill(`联合验收 V${index + 1}`);
    await click(admin, '确认并发布');
    await admin.locator('.history-card.selected .branch-select[aria-label*="已确认"]').waitFor();
  }
  return { shared, expected };
}

async function checkCanvas({ admin, member, click, shot }) {
  await member.reload();
  await openCanvasBoard(member);
  await openReviewPanel(member, '检查与编辑');
  await member.locator('.review-board-name').getByText(/版本4/).waitFor();
  const surface = member.locator('.surface');
  await surface.locator('img').evaluate((img) => img.decode());
  const initialZoom = Number(await surface.getAttribute('data-scale'));
  await surface.hover();
  await member.mouse.wheel(0, -105);
  await member.waitForFunction(
    (z) => Number(document.querySelector('.surface').dataset.scale) > z,
    initialZoom
  );
  await click(member, '缩放比例');
  await click(member, '适配');
  const startX = Number(await surface.getAttribute('data-pan-x'));
  const viewport = await member.locator('.viewport').boundingBox();
  await member.mouse.move(viewport.x + 20, viewport.y + 20);
  await member.mouse.down({ button: 'middle' });
  await member.mouse.move(viewport.x + 70, viewport.y + 40, { steps: 4 });
  await member.mouse.up({ button: 'middle' });
  assert.ok(Number(await surface.getAttribute('data-pan-x')) > startX);
  await click(member, '缩放比例');
  await click(member, '适配');
  await member.getByLabel('选择图层').getByRole('button').first().click();
  await member.locator('.props dd').first().waitFor();
  await click(member, '添加评论 (N)');
  const rect = await surface.boundingBox();
  await member.mouse.move(rect.x + rect.width * 0.3, rect.y + rect.height * 0.4);
  await member.mouse.down();
  await member.mouse.move(rect.x + rect.width * 0.5, rect.y + rect.height * 0.6, { steps: 4 });
  await member.mouse.up();
  await member.getByLabel('评论内容').fill('核对两版共用图标');
  await click(member, '发送评论');
  await member.locator('.comment-bubble').getByText('核对两版共用图标', { exact: true }).waitFor();
  await member.locator('.review-surface .annotation').waitFor();
  await click(member.locator('.comment-bubble'), '第 1 条评论的更多操作');
  await shot(member, '13-canvas-comment');
  await click(member, '删除第 1 条评论');
  await member.getByRole('dialog').getByRole('button', { name: '取消' }).click();
  await member.locator('.pin').waitFor();
  await click(member, '添加评论 (N)');
  await surface.click();
  await member.getByLabel('评论内容').fill('临时标注，待管理员清理');
  await click(member, '发送评论');
  await member.getByRole('button', { name: /临时标注，待管理员清理/ }).waitFor();
  await admin.reload();
  await openReviewPanel(admin, '评论列表');
  await admin.getByRole('button', { name: /临时标注，待管理员清理/ }).click();
  await click(admin.locator('.comment-bubble'), '第 2 条评论的更多操作');
  await click(admin, '删除第 2 条评论');
  await admin.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click();
  await admin
    .getByRole('button', { name: /临时标注，待管理员清理/ })
    .waitFor({ state: 'detached' });
  assert.equal(await admin.locator('.pin').count(), 1);
  assert.equal(await admin.locator('.review-surface .annotation').count(), 0);
}

async function removeMiddleVersion({ admin, member, click, shot }) {
  await openReviewPanel(member, '版本比较');
  assert.equal(await member.getByRole('button', { name: /^删除 V/ }).count(), 0);
  await openReviewPanel(admin, '版本比较');
  const dialog = admin.getByRole('dialog');
  const deletions = [];
  admin.on('request', (req) => {
    if (req.method() === 'DELETE') deletions.push(req.url());
  });
  await click(admin, 'V2 版本操作');
  await click(admin, '删除 V2');
  await dialog.getByText(/V3 的变更摘要将改为对照 V1/).waitFor();
  await shot(admin, '14-delete-preview');
  await click(admin, '取消');
  assert.deepEqual(deletions, []);
  const versions = admin.getByLabel('交付版本');
  assert.equal(await versions.locator('option').count(), 4);
  const target = await versions.getByText('交付 V2 · 已确认').getAttribute('value');
  const resume = Promise.withResolvers();
  const pathToRelease = `/api/releases/${target}`;
  await member.route(
    '**' + pathToRelease,
    async (route) => {
      await resume.promise;
      await route.continue();
    },
    { times: 1 }
  );
  const pending = member.waitForRequest((req) => new URL(req.url()).pathname === pathToRelease);
  await member.getByLabel('交付版本').selectOption(target);
  await pending;
  await click(admin, 'V2 版本操作');
  await click(admin, '删除 V2');
  await click(admin, '确认删除');
  await admin.getByRole('button', { name: '删除 V2' }).waitFor({ state: 'detached' });
  const missing = member.waitForResponse((res) => new URL(res.url()).pathname === pathToRelease);
  resume.resolve();
  assert.equal((await missing).status(), 404);
  await member.waitForFunction(
    () => document.querySelector('[aria-label="交付版本"]').options.length === 3
  );
  assert.match(await member.getByLabel('交付版本').locator('option:checked').textContent(), /V4/);
  assert.deepEqual(
    deletions.map((url) => new URL(url).pathname),
    [`/api/releases/${target}`]
  );
  assert.deepEqual(
    await versions.locator('option').allTextContents(),
    [4, 3, 1].map((n) => `交付 V${n} · 已确认`)
  );
  await shot(admin, '15-remaining-versions');
  await openReviewPanel(member, '评论列表');
  await member.getByRole('button', { name: /远山 · 核对两版共用图标/ }).click();
  await member.locator('.review-surface .annotation').waitFor();
}

async function checkDownloads({ member, click, dir, shot, shared, expected }) {
  const hashes = {};
  await openReviewPanel(member, '源稿与素材');
  for (const version of [3, 4]) {
    await member.getByLabel('交付版本').selectOption({ label: `交付 V${version} · 已确认` });
    await member.getByText(`联合验收 V${version}`, { exact: true }).waitFor();
    await openReviewPanel(member, '源稿与素材');
    const card = member.locator('.asset-card').filter({ hasText: `图层 #${shared.layerId}` });
    const [download] = await Promise.all([
      member.waitForEvent('download'),
      card.getByRole('link', { name: '下载', exact: true }).click()
    ]);
    const saved = path.join(dir, `V${version}-shared.png`);
    await download.saveAs(saved);
    const actual = await fs.readFile(saved);
    assert.deepEqual(actual, expected);
    hashes[`V${version}`] = createHash('sha256').update(actual).digest('hex');
    await shot(member, `16-download-v${version}`);
  }
  await fs.writeFile(
    path.join(dir, 'download-sha256.json'),
    JSON.stringify(
      {
        layer: shared.layerId,
        originalV2: createHash('sha256').update(expected).digest('hex'),
        ...hashes
      },
      null,
      2
    )
  );
}
