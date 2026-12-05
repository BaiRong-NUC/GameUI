import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipSync, unzipSync, strFromU8 } from 'fflate';

export async function checkBrowserCorrections({ admin, artist, dev, dir, click, files }) {
  await click(artist, '素材库');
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
  await card.getByRole('button', { name: '更新此切图' }).click();
  await artist
    .getByRole('dialog')
    .getByText(/交付 V2.*素材 V2/)
    .waitFor();
  await artist.screenshot({ path: path.join(dir, 'update-slice.png') });
  await click(artist, '关闭');
  const versions = artist.getByLabel('交付版本');
  await versions.selectOption({ index: 1 });
  await artist.getByText(/历史版本 V1/).waitFor();
  assert.equal(await artist.getByRole('button', { name: '为此文件导入新版' }).count(), 0);
  assert.equal(await artist.getByText('新增', { exact: true }).count(), files.real ? 5 : 4);
  await artist.getByRole('link', { name: '下载交付 V1 切图包' }).waitFor();
  await artist.screenshot({ path: path.join(dir, 'history.png') });
  await click(artist, '返回最新版 V2');
  await click(artist, '为此文件导入新版');
  await artist
    .getByRole('dialog')
    .getByText(/基于当前最新版 V2/)
    .waitFor();
  await artist.screenshot({ path: path.join(dir, 'new-version.png') });
  await click(artist, '关闭');
  const archive = unzipSync(fs.readFileSync(files.v1)),
    file = Object.keys(archive).find((n) => n.startsWith('slices/') && n.endsWith('.png'));
  const packFile = path.join(dir, '普通切图包.zip');
  fs.writeFileSync(packFile, zipSync({ '资源/sample.png': archive[file] }));
  await click(artist, '画板检查');
  await click(artist, '挂接普通切图包');
  await artist.getByLabel('切图包名称').fill('界面控件');
  await artist.getByLabel('普通切图 ZIP').setInputFiles(packFile);
  await click(artist, '保存切图包草稿');
  await click(artist, '确认交付');
  await click(artist, '确认并发布');
  await artist.getByText('● 已确认交付').waitFor();
  await dev.reload();
  await click(dev, '画板检查');
  await click(dev, '界面控件（1 张）');
  await dev.getByLabel(/资源\/sample.png/).check();
  const [download] = await Promise.all([
    dev.waitForEvent('download'),
    dev.getByRole('link', { name: '下载所选 1 张' }).click()
  ]);
  const saved = path.join(dir, '研发普通切图.zip');
  await download.saveAs(saved);
  assert.deepEqual(
    Buffer.from(unzipSync(fs.readFileSync(saved))['资源/sample.png']),
    Buffer.from(archive[file])
  );
  await click(dev, '关闭');
  const [unity] = await Promise.all([
    dev.waitForEvent('download'),
    dev.getByRole('link', { name: '导出 Unity 布局' }).click()
  ]);
  const exported = path.join(dir, 'Unity布局.zip');
  await unity.saveAs(exported);
  const zip = unzipSync(fs.readFileSync(exported));
  assert.equal(JSON.parse(strFromU8(zip['manifest.json'])).design, 'preview.webp');
  assert.ok(!zip['design.png']);
  if (files.source) {
    await click(artist, '＋ 新增设计文件');
    await artist
      .getByRole('dialog')
      .getByText(/目标项目/)
      .waitFor();
    await artist.getByLabel('交付格式').selectOption('image');
    await artist.getByLabel('独立设计文件').setInputFiles(files.source);
    await artist.getByLabel('版本说明').fill('独立 PSD 入库');
    await click(artist, '导入为草稿');
    await artist.getByText('● 草稿待确认').waitFor();
    await artist.getByRole('heading', { name: path.basename(files.source), exact: true }).waitFor();
    await artist.screenshot({ path: path.join(dir, 'standalone.png') });
    await click(artist, '素材库');
    assert.equal(await artist.getByRole('button', { name: '编辑源稿附件' }).count(), 0);
    await click(artist, '确认交付');
    await click(artist, '确认并发布');
    await click(artist, '编辑源稿附件');
    await artist.getByText('选择新的源稿文件', { exact: true }).waitFor();
    await artist.getByLabel('交付路径').fill('输出/错误.png');
    await artist.getByLabel('变更说明').fill('调整下载名');
    await click(artist, '保存为草稿');
    await artist
      .getByRole('dialog')
      .getByText(/交付路径的扩展名须与当前源稿一致，请使用 .psd/)
      .waitFor();
    assert.equal(await artist.getByLabel('交付版本').locator('option').count(), 1);
    await artist.screenshot({ path: path.join(dir, 'source-path-error.png') });
    await artist.getByLabel('交付路径').fill('输出/新主稿.PSD');
    await click(artist, '保存为草稿');
    await artist.getByText('输出/新主稿.PSD', { exact: true }).waitFor();
    assert.equal(await artist.getByLabel('交付版本').locator('option').count(), 2);
    const [sourceFile] = await Promise.all([
      artist.waitForEvent('download'),
      artist.getByRole('link', { name: '下载', exact: true }).click()
    ]);
    assert.equal(sourceFile.suggestedFilename(), '新主稿.PSD');
    assert.deepEqual(fs.readFileSync(await sourceFile.path()), fs.readFileSync(files.source));
  }
  await click(admin, '返回项目库');
  await click(admin, '新建项目');
  await admin.getByLabel('项目名称', { exact: true }).fill('第二项目');
  await click(admin, '创建项目');
  await click(admin, '设置');
  await click(admin, '邀请成员');
  await admin.getByRole('dialog').getByLabel('项目角色').selectOption('developer');
  await click(admin, '生成邀请链接');
  const url = await admin.getByLabel('邀请链接').inputValue();
  await click(admin, '关闭');
  await dev.goto(url);
  await click(dev, '以 研发验收 加入');
  assert.equal(await dev.getByLabel('当前项目', { exact: true }).textContent(), '第二项目');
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
  admin.once('dialog', (d) => d.accept());
  await click(admin, '移出项目');
  await admin.getByRole('button', { name: '移出项目' }).waitFor({ state: 'detached' });
  await dev.reload();
  await dev.getByRole('heading', { name: '项目库' }).waitFor();
  await admin.getByLabel('管理项目').selectOption({ label: '雾岭勘探 · 设计组' });

  admin.once('dialog', (d) => d.accept());
  await admin
    .locator('.history-line')
    .filter({ hasText: '研发验收' })
    .getByRole('button', { name: '移出项目' })
    .click();
  await admin.getByLabel('研发验收的项目角色').waitFor({ state: 'detached' });
  await dev.reload();
  await dev.getByRole('heading', { name: '暂无可访问的项目' }).waitFor();
  await dev.getByText('研发验收 · 暂无项目').waitFor();
}
