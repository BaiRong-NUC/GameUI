import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { boardMoveFixture, scopePackage } from './scope-fixture.js';

export async function checkScopeDialog({ page, click, dir, files }) {
  const dual = scopePackage(files.v1),
    single = scopePackage(files.v2, { single: true });
  const folder = path.join(dir, '旧脚本单板目录');
  for (const [name, bytes] of Object.entries(unzipSync(single))) {
    const target = path.resolve(folder, name);
    assert.ok(target.startsWith(folder + path.sep));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  const screenshot = (name) => page.screenshot({ path: path.join(dir, name + '.png') });
  const dialog = page.getByRole('dialog'),
    confirm = dialog.getByRole('button', { name: '确认保存草稿' });
  const versions = page.getByLabel('交付版本'),
    boards = page.getByLabel('画板', { exact: true });
  async function openImport(
    first,
    mode,
    archive = first ? dual : single,
    feedback = '核对画板更新范围'
  ) {
    await click(page, first ? '新增设计文件' : '为此文件导入新版');
    await click(page, 'Photoshop 交付包');
    await page.getByLabel('交付格式').selectOption(mode);
    await page.getByLabel('PS 交付包', { exact: true }).setInputFiles(
      mode === 'folder'
        ? folder
        : {
            name: '旧脚本交付.zip',
            mimeType: 'application/zip',
            buffer: Buffer.from(archive)
          }
    );
    await page.getByLabel('版本说明').fill(first ? '首版双画板' : '核对旧单板包');
    await click(page, first ? '导入为草稿' : '检查导入范围');
    if (!first && feedback) await dialog.getByText(feedback, { exact: true }).waitFor();
  }
  async function publish() {
    await page.getByRole('button', { name: /^确认交付 V\d+$/ }).click();
    await click(page, '确认并发布');
    await page.getByText('● 已确认交付').waitFor();
  }
  await click(page, '新建项目');
  await page.getByLabel('项目名称', { exact: true }).fill('旧交付范围回归');
  await click(page, '创建项目');
  await openImport(true, 'zip');
  await publish();
  assert.equal(await boards.locator('option').count(), 2);
  await openImport(false, 'zip');
  assert.equal(await dialog.locator('input:checked').count(), 0);
  assert.equal(await confirm.isDisabled(), true);
  await screenshot('scope-choice');
  await dialog.getByRole('radio', { name: '完整替换', exact: true }).check();
  await dialog.getByText('预计移除 1 个画板、2 张切图').waitFor();
  assert.equal(await dialog.locator('li').count(), 3);
  await screenshot('scope-full-v1');
  await click(page, '取消');
  await page.reload();
  await page.getByText('● 已确认交付').waitFor();
  assert.equal(await versions.locator('option').count(), 1);
  await openImport(false, 'folder');
  await dialog.getByRole('radio', { name: '仅更新包中画板' }).check();
  await dialog.getByText('预计移除 0 个画板、0 张切图').waitFor();
  await screenshot('scope-selected');
  await confirm.click();
  await page.getByText('● 草稿待确认').waitFor();
  assert.equal(await boards.locator('option').count(), 2);
  await publish();
  await openImport(false, 'zip');
  await dialog.getByRole('radio', { name: '完整替换' }).check();
  await dialog.getByText(/当前底本为交付 V2/).waitFor();
  await confirm.click();
  await page.getByText('● 草稿待确认').waitFor();
  assert.equal(await boards.locator('option').count(), 1);
  await publish();
  await versions.selectOption({ index: 2 });
  await page.getByText(/历史版本 V1/).waitFor();
  assert.equal(await boards.locator('option').count(), 2);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: '下载交付 V1 切图包' }).click()
  ]);
  const file = path.join(dir, '范围回归-V1四张切图.zip');
  await download.saveAs(file);
  const actual = unzipSync(fs.readFileSync(file)),
    expected = unzipSync(dual);
  assert.equal(Object.keys(actual).length, 4);
  for (const [name, bytes] of Object.entries(actual))
    assert.deepEqual(bytes, expected['slices/' + name]);
  await screenshot('scope-v1-history');

  const { pack, original, moved } = await boardMoveFixture();
  await click(page, '返回项目库');
  await click(page, '新建项目');
  await page.getByLabel('项目名称', { exact: true }).fill('跨画板局部更新');
  await click(page, '创建项目');
  await openImport(true, 'zip', pack(['A', 'B'], 'B', original));
  await publish();
  await openImport(false, 'zip', pack(['A'], 'A', moved, 'selected'), null);
  const failure = page.locator('.import-job').filter({ hasText: /#110.*B.*A.*一起导出/ });
  await failure.getByRole('button', { name: '收起任务' }).click();
  await failure.waitFor({ state: 'detached' });
  await openImport(false, 'zip', pack(['A'], 'A', moved));
  await dialog.getByRole('radio', { name: '仅更新包中画板' }).check();
  await dialog.getByText(/#110.*B.*A.*一起导出/).waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await dialog.getByRole('radio', { name: '完整替换' }).check();
  assert.equal(await confirm.isEnabled(), true);
  await confirm.click();
  await page.getByText('● 草稿待确认').waitFor();
  await publish();
  assert.equal(await boards.locator('option').count(), 1);
}
