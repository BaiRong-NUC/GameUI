import { openReviewPanel } from './canvas-sidebar.js';
import { openLegacyImport } from './legacy-upload.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';

export async function checkBrowserCorrections({ admin, artist, dev, dir, click, files }) {
  await openReviewPanel(artist, '源稿与素材');
  const card = artist
    .locator('.asset-card')
    .filter({ has: artist.getByText('修改', { exact: true }) });
  assert.equal(await card.count(), 1);
  assert.equal(
    await artist
      .locator('.asset-card')
      .filter({ has: artist.getByText('沿用', { exact: true }) })
      .count(),
    files.real ? 4 : 3
  );
  await card.getByText('素材 V2', { exact: true }).waitFor();
  await card.getByText(new RegExp('图层 #' + files.key)).waitFor();
  assert.equal(await artist.getByRole('button', { name: '更新此切图' }).count(), 0);
  const versions = artist.getByLabel('交付版本');
  await versions.selectOption({ index: 1 });
  await artist.getByText(/历史版本 V1/).waitFor();
  assert.equal(await artist.getByRole('button', { name: '为此文件导入新版' }).count(), 0);
  assert.equal(await artist.getByText('新增', { exact: true }).count(), files.real ? 5 : 4);
  await artist.getByRole('link', { name: '下载交付 V1 切图包' }).waitFor();
  await artist.screenshot({ path: path.join(dir, 'history.png') });
  await click(artist, '返回最新版 V2');
  assert.equal(await artist.getByRole('button', { name: /导入新版|新增设计文件/ }).count(), 0);
  await openReviewPanel(artist, '检查与编辑');
  assert.equal(await artist.getByRole('button', { name: '挂接普通切图包' }).count(), 0);
  await dev.reload();
  await openReviewPanel(dev, '检查与编辑');
  const [unity] = await Promise.all([
    artist.waitForEvent('download'),
    artist.getByRole('link', { name: '导出 Unity 布局' }).click()
  ]);
  const exported = path.join(dir, 'Unity布局.zip');
  await unity.saveAs(exported);
  const zip = unzipSync(fs.readFileSync(exported));
  assert.equal(JSON.parse(strFromU8(zip['manifest.json'])).design, 'design.png');
  assert.ok(zip['design.png']);
  if (files.source) {
    const previousDocument = new URL(artist.url()).searchParams.get('doc');
    await openLegacyImport(artist, 'new');
    await artist
      .getByRole('dialog')
      .getByText(/目标项目/)
      .waitFor();
    await artist.getByLabel('独立设计文件').setInputFiles(files.source);
    await click(artist, '导入为草稿');
    await artist.waitForURL(
      (url) => url.searchParams.has('doc') && url.searchParams.get('doc') !== previousDocument
    );
    await openReviewPanel(artist, '源稿与素材');
    await artist.getByText('● 草稿待确认').waitFor();
    await artist
      .getByRole('heading', { name: path.basename(files.source), level: 1, exact: true })
      .waitFor();
    await artist.screenshot({ path: path.join(dir, 'standalone.png') });
    await openReviewPanel(artist, '源稿与素材');
    assert.equal(await artist.getByRole('button', { name: '编辑源稿附件' }).count(), 0);
    await click(artist, '确认交付 V1');
    await artist
      .getByRole('dialog')
      .getByRole('textbox', { name: '版本说明' })
      .fill('独立 PSD 入库');
    await click(artist, '确认并发布');
    await artist.getByText('● 已确认交付').waitFor();
    assert.equal(await artist.getByRole('button', { name: '编辑源稿附件' }).count(), 0);
    const [sourceFile] = await Promise.all([
      artist.waitForEvent('download'),
      artist.locator('.asset-source').getByRole('link', { name: '下载', exact: true }).click()
    ]);
    assert.equal(sourceFile.suggestedFilename(), path.basename(files.source));
    assert.deepEqual(fs.readFileSync(await sourceFile.path()), fs.readFileSync(files.source));
  }
  await click(admin, '返回项目库');
  await click(admin, '新建项目');
  await admin.getByLabel('项目名称', { exact: true }).fill('第二项目');
  await click(admin, '创建项目');
  await admin.locator('.project-bar .crumb').filter({ hasText: '第二项目' }).waitFor();
  const pid = new URL(admin.url()).searchParams.get('project');
  const memberApi = new URL(`/api/projects/${pid}/`, admin.url()).href;
  for (let i = 0; i < 3; i++)
    assert.equal(
      (await admin.request.post(memberApi + 'invites', { data: { role: 'viewer' } })).status(),
      201
    );
  await click(admin, '设置');
  const count = admin.locator('.invites-title .settings-count');
  await count.filter({ hasText: /^3$/ }).waitFor();
  await click(admin, '邀请成员');
  await admin.getByRole('dialog').getByRole('radio', { name: '研发' }).check();
  await admin.getByRole('dialog').getByText('已发布版本的切图、切图包和 Unity 布局').waitFor();
  await admin.getByRole('dialog').screenshot({ path: path.join(dir, 'project-invite.png') });
  await click(admin, '生成邀请链接');
  const url = await admin.getByLabel('邀请链接').inputValue();
  await count.filter({ hasText: /^4$/ }).waitFor();
  await click(admin, '关闭');
  await admin.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await dev.goto(url);
  await click(dev, '以 研发验收 加入');
  await dev.locator('.project-bar .crumb').filter({ hasText: '第二项目' }).waitFor();
  await admin.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await count.filter({ hasText: /^3$/ }).waitFor();
  const { invites } = await (await admin.request.get(memberApi + 'members')).json();
  assert.equal(invites.length, 3);
  for (const { id } of invites)
    assert.ok((await admin.request.delete(memberApi + 'invites/' + id)).ok());
  await count.filter({ hasText: /^0$/ }).waitFor();
  await click(admin, '邀请成员');
  await click(admin, '生成邀请链接');
  const pending = await admin.getByLabel('邀请链接').inputValue();
  await click(admin, '关闭');

  const role = admin.getByLabel('研发验收的项目角色');
  await role.selectOption('viewer');
  await admin.getByText('研发验收的项目角色已保存', { exact: true }).waitFor();
  await admin.screenshot({ path: path.join(dir, 'members.png') });
  await click(admin, '撤销邀请');
  await admin.getByText('暂无待用邀请').waitFor();
  assert.equal(
    (
      await admin.request.get(
        new URL(
          '/api/invites/' + new URLSearchParams(new URL(pending).hash.slice(1)).get('invite'),
          url
        ).href
      )
    ).status(),
    404
  );
  await dev.reload();
  await dev.getByText('研发验收 · 访客').waitFor();
  await click(admin, '移出项目');
  await click(admin, '确认移出');
  await admin.getByRole('button', { name: '移出项目' }).waitFor({ state: 'detached' });
  await dev.reload();
  await dev.getByRole('heading', { name: '项目库' }).waitFor();
  await admin.getByLabel('管理项目').click();
  await admin.getByRole('searchbox', { name: '搜索项目名称' }).fill('雾岭');
  await admin
    .locator('.managed-project-options')
    .getByRole('button', { name: '雾岭勘探 · 设计组' })
    .click();

  await admin
    .locator('.history-line')
    .filter({ hasText: '研发验收' })
    .getByRole('button', { name: '移出项目' })
    .click();
  await click(admin, '确认移出');
  await admin.getByLabel('研发验收的项目角色').waitFor({ state: 'detached' });
  await dev.reload();
  await dev.getByRole('heading', { name: '暂无可访问的项目' }).waitFor();
  await dev.getByText('研发验收 · 暂无项目').waitFor();
}
