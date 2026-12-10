import { openReviewPanel } from './canvas-sidebar.js';
import { uploadLegacy } from './legacy-upload.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { boardMoveFixture, scopePackage } from './scope-fixture.js';

export async function checkScopeDialog({ page, click, dir, files }) {
  const dual = scopePackage(files.v1),
    single = scopePackage(files.v2, { single: true });
  const screenshot = (name) => page.screenshot({ path: path.join(dir, name + '.png') });
  const dialog = page.getByRole('dialog'),
    confirm = dialog.getByRole('button', { name: '确认保存草稿' });
  const versions = page.getByLabel('交付版本'),
    boards = page.getByLabel('画板', { exact: true });
  async function openImport(first, archive = first ? dual : single, feedback = '核对画板更新范围') {
    await uploadLegacy(page, first, archive);
    if (!first && feedback) await dialog.getByText(feedback, { exact: true }).waitFor();
  }
  async function openDraft() {
    await page.locator('.review-surface').waitFor();
    await openReviewPanel(page, '图层与切图');
  }
  async function publish() {
    await page.getByRole('button', { name: /^确认交付 V\d+$/ }).click();
    await page.getByLabel('版本说明').fill('画板更新');
    await click(page, '确认并发布');
    await page.getByText('● 已确认交付').waitFor();
  }
  await click(page, '新建项目');
  await page.getByLabel('项目名称', { exact: true }).fill('旧交付范围回归');
  await click(page, '创建项目');
  await openImport(true);
  await openDraft();
  await publish();
  assert.equal(await boards.locator('option').count(), 2);
  await openImport(false);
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
  await openImport(false);
  await dialog.getByRole('radio', { name: '仅更新包中画板' }).check();
  await dialog.getByText('预计移除 0 个画板、0 张切图').waitFor();
  await screenshot('scope-selected');
  await confirm.click();
  await openDraft();
  await page.getByText('● 草稿待确认').waitFor();
  assert.equal(await boards.locator('option').count(), 2);
  await publish();
  await openImport(false);
  await dialog.getByRole('radio', { name: '完整替换' }).check();
  await dialog.getByText(/当前底本为交付 V2/).waitFor();
  await confirm.click();
  await openDraft();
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
  await click(page, '返回项目画布');
  await click(page, '返回项目库');
  await click(page, '新建项目');
  await page.getByLabel('项目名称', { exact: true }).fill('跨画板局部更新');
  await click(page, '创建项目');
  await openImport(true, pack(['A', 'B'], 'B', original));
  await openDraft();
  await publish();
  await openImport(false, pack(['A'], 'A', moved, 'selected'), null);
  const failure = page.locator('.import-job').filter({ hasText: /#110.*B.*A.*一起导出/ });
  await failure.getByRole('button', { name: '收起任务' }).click();
  await failure.waitFor({ state: 'detached' });
  await openImport(false, pack(['A'], 'A', moved));
  await dialog.getByRole('radio', { name: '仅更新包中画板' }).check();
  await dialog.getByText(/#110.*B.*A.*一起导出/).waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await dialog.getByRole('radio', { name: '完整替换' }).check();
  assert.equal(await confirm.isEnabled(), true);
  await confirm.click();
  await openDraft();
  await page.getByText('● 草稿待确认').waitFor();
  await publish();
  assert.equal(await boards.locator('option').count(), 1);
}
