import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { service } from './service.js';
import { openCanvasBoard, openReviewPanel, returnToCanvas } from './canvas-sidebar.js';
import { boardMoveFixture } from './scope-fixture.js';
import { checkIntegratedDelivery } from './integrated-delivery.js';
import { checkCommentNavigation } from './browser-comment-navigation.js';

test('浏览器 · 注册、跨项目授权与撤权、评论画布、删除中间版与共享图片取件', async (t) => {
  const preview = process.env.GAMEUI_INTEGRATION_PREVIEW;
  if (preview) await fs.mkdir(preview, { recursive: true });
  const dir = await fs.mkdtemp(path.join(preview || os.tmpdir(), 'gameui-invite-ui-'));
  const server = service(path.join(dir, 'data'));
  t.after(async () => {
    await server.stop();
    if (!preview) await fs.rm(dir, { recursive: true, force: true });
  });
  await server.start();
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const errors = [];
  async function page() {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(10000);
    return page;
  }
  const evidence = process.env.GAMEUI_INVITE_EVIDENCE || (preview && path.join(dir, 'evidence'));
  if (evidence) await fs.mkdir(evidence, { recursive: true });
  const shot = async (page, name, mask = []) => {
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, name + '.png'),
        mask,
        maskColor: '#59695f'
      });
  };
  const password = randomUUID();
  if (preview) {
    await fs.writeFile(path.join(dir, 'preview-login.txt'), `root / 远山\n${password}\n`);
    console.log(`联合验收临时目录 ${dir}`);
  }
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
  const heading = (page, name) => page.getByRole('heading', { name, exact: true }).waitFor();
  async function credentials(page, name, submit) {
    await page.getByLabel('账号', { exact: true }).fill(name);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await click(page, submit);
  }
  const admin = await page(),
    member = await page();
  await admin.goto(server.url);
  await credentials(admin, 'root', '建立工作台');
  await click(admin, '设置');
  await click(admin, '邀请注册工作台');
  await click(admin, '生成注册链接');
  const link = admin.getByLabel('邀请链接');
  const registration = await link.inputValue();
  await shot(admin, '01-root-invite', [link]);
  await click(admin, '关闭');
  await click(admin, '项目库');
  for (const name of ['项目 A', '项目 B']) {
    if (name === '项目 B') await click(admin, '返回项目库');
    await click(admin, '新建项目');
    await admin.getByLabel('项目名称', { exact: true }).fill(name);
    await click(admin, '创建项目');
    await admin
      .getByRole('navigation', { name: '项目导航' })
      .getByText(name, { exact: true })
      .waitFor();
  }
  const projectB = new URL(admin.url()).searchParams.get('project');
  const { pack, original } = await boardMoveFixture();
  const upload = await admin.request.post(`${server.url}/api/projects/${projectB}/import`, {
    multipart: {
      archive: {
        name: '交付.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(pack(['A'], 'A', original))
      },
      note: '项目 B 已发布资料'
    }
  });
  assert.equal(upload.status(), 200);
  const releaseUrl = `${server.url}/api/releases/${(await upload.json()).id}`;
  assert.equal((await admin.request.post(releaseUrl + '/confirm')).status(), 200);
  await member.goto(registration);
  await member.getByLabel('账号', { exact: true }).waitFor();
  await shot(member, '02-registration');
  await credentials(member, '远山', '注册并进入工作台');
  await heading(member, '暂无可访问的项目');
  assert.deepEqual(await (await member.request.get(server.url + '/api/projects')).json(), []);
  assert.equal((await member.request.get(releaseUrl)).status(), 403);
  assert.equal(new URL(member.url()).hash, '');
  await click(member, '退出');
  await credentials(member, '远山', '登录');
  await heading(member, '暂无可访问的项目');
  await shot(member, '03-empty-workspace');
  const retry = await page();
  await retry.goto(registration);
  await retry.getByText('工作台邀请已使用或过期', { exact: true }).waitFor();
  await shot(retry, '04-invite-used');
  await retry.close();
  async function chooseProject(page, name) {
    if (await page.locator('.review-shell').count()) await returnToCanvas(page);
    if (!(await page.getByRole('heading', { name: '项目库', exact: true }).count())) {
      const library = page.getByRole('button', { name: '项目库', exact: true });
      if (await library.count()) await library.click();
      else await click(page, '返回项目库');
    }
    await page.getByLabel('搜索项目名称').fill(name);
    await page.getByRole('button', { name, exact: true }).dblclick();
    await page
      .getByRole('navigation', { name: '项目导航' })
      .getByText(name, { exact: true })
      .waitFor();
  }
  async function findAccount() {
    await admin.getByText('添加已有账号', { exact: true }).click();
    await admin.getByLabel('账号名称或前缀').fill('远山');
    await click(admin, '查找账号');
  }
  for (const [project, role] of [
    ['项目 A', 'designer'],
    ['项目 B', 'viewer']
  ]) {
    await chooseProject(admin, project);
    await click(admin, '设置');
    await findAccount();
    await admin.getByLabel('选择账号').selectOption({ label: '远山' });
    await admin.getByLabel('分配角色').selectOption(role);
    if (role === 'designer') {
      const fields = admin.locator(
        '.account-picker-results select, .account-picker-results button'
      );
      const bounds = () =>
        fields.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
      const desktop = await bounds();
      assert.ok(desktop.every((box) => Math.abs(box.bottom - desktop[0].bottom) < 1));
      const search = admin.getByLabel('账号名称或前缀');
      const formBounds = () => admin.locator('.account-picker').boundingBox();
      const withResults = await formBounds();
      await search.fill('');
      assert.deepEqual(await formBounds(), withResults);
      assert.ok(await admin.getByRole('button', { name: '添加到项目' }).isDisabled());
      await search.fill('远山');
      await click(admin, '查找账号');
      await admin.getByLabel('选择账号').selectOption({ label: '远山' });
      await admin.getByLabel('分配角色').selectOption(role);
      assert.deepEqual(await formBounds(), withResults);
      await shot(admin, '05-existing-account-picker');
      await admin.setViewportSize({ width: 360, height: 800 });
      const mobile = await bounds();
      assert.ok(mobile[1].top >= mobile[0].bottom);
      assert.ok(mobile.every((box) => box.left >= 0 && box.right <= 360));
      await admin.setViewportSize({ width: 1280, height: 800 });
    }
    await click(admin, '添加到项目');
    const saved = admin.getByLabel('远山的项目角色');
    assert.equal(await saved.inputValue(), role);
    await shot(admin, role === 'designer' ? '06-project-a' : '07-project-b');
    await findAccount();
    await admin.getByText(/“远山”已在本项目/).waitFor();
    assert.ok(await admin.getByRole('button', { name: '添加到项目' }).isDisabled());
    if (role === 'designer') await shot(admin, '08-duplicate');
    await click(admin, '返回项目');
  }
  await chooseProject(admin, '项目 A');
  await click(admin, '设置');
  const assignee = admin.locator('.member-row').filter({ hasText: '远山' });
  const globalBadge = admin.locator('.project-roster .admin-badge');
  await globalBadge.waitFor();
  assert.equal(await globalBadge.textContent(), '管理员');
  assert.equal(
    await globalBadge.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(238, 234, 250)'
  );
  assert.equal(await globalBadge.locator('..').locator('.lead-badge').count(), 0);
  for (const checked of [true, false]) {
    await click(admin, '任命项目管理员');
    await admin.getByRole('checkbox', { name: '设 远山 为项目管理员' }).setChecked(checked);
    await click(admin, '保存项目管理员');
    await admin.getByRole('dialog').waitFor({ state: 'hidden' });
    await assignee
      .getByText('项目管理员', { exact: true })
      .waitFor({ state: checked ? 'visible' : 'hidden' });
    if (checked) {
      for (const [column, control] of [
        [2, '.project-role-picker'],
        [3, '.lead-badge']
      ]) {
        const title = await admin
          .locator(`.member-table-head > :nth-child(${column})`)
          .boundingBox();
        const cell = await assignee.locator(control).boundingBox();
        assert.ok(
          Math.abs(title.x + title.width / 2 - cell.x - cell.width / 2) < 1,
          '表头与成员控件中心对齐'
        );
      }
    }
  }
  await admin.getByLabel('远山的项目角色').selectOption('developer');
  await admin.getByText('远山的项目角色已保存', { exact: true }).waitFor();
  await admin.getByLabel('远山的项目角色').waitFor();
  await click(admin, '返回项目');
  await admin.locator('.project-bar').waitFor();
  assert.equal(await admin.getByRole('button', { name: '信箱', exact: true }).count(), 1);
  await member.reload();
  await chooseProject(member, '项目 A');
  await member.getByText('远山 · 研发', { exact: true }).waitFor();
  assert.equal(await member.getByRole('button', { name: '设置' }).count(), 0);
  const projectA = new URL(member.url()).searchParams.get('project');
  assert.equal(
    (
      await member.request.get(server.url + `/api/projects/${projectA}/member-candidates?name=a`)
    ).status(),
    403
  );
  await chooseProject(member, '项目 B');
  await member.getByText('远山 · 访客', { exact: true }).waitFor();
  await openCanvasBoard(member);
  await openReviewPanel(member, '版本比较');
  await member.locator('.release-meta').getByText('项目 B 已发布资料', { exact: true }).waitFor();
  await shot(member, '09-member-project-b');
  await click(admin, '设置');
  await click(admin, '邀请成员');
  await admin.getByRole('dialog').getByRole('radio', { name: '研发' }).check();
  await click(admin, '生成邀请链接');
  const legacy = await page();
  await legacy.goto(await link.inputValue());
  await credentials(legacy, '项目邀请用户', '设置密码并加入');
  await legacy.getByText('项目邀请用户 · 研发', { exact: true }).waitFor();
  await shot(legacy, '10-project-invite');
  await checkIntegratedDelivery({ admin, member, dir, click, chooseProject, shot });
  await openReviewPanel(member, '检查与编辑');
  await checkCommentNavigation({ admin, artist: legacy, dev: member, dir: evidence || dir, click });
  const authors = member.getByLabel('按用户筛选');
  await authors.selectOption({ label: '远山' });
  await chooseProject(member, '项目 B');
  await openCanvasBoard(member);
  await openReviewPanel(member, '评论列表');
  await member.getByText('该设计图无评论').waitFor();
  assert.deepEqual(await authors.locator('option').allTextContents(), ['全部成员']);
  assert.equal(await member.locator('.pin, .comment-row, .overlay .annotation').count(), 0);
  await shot(member, '17-project-b-empty-comments');
  await chooseProject(member, '项目 A');
  await openCanvasBoard(member);
  await openReviewPanel(member, '评论列表');
  await member.getByRole('button', { name: /定位第 35 条评论/ }).waitFor();
  assert.equal(await authors.inputValue(), '');
  assert.equal(await member.locator('.comment-row').count(), 35);
  await shot(member, '18-project-a-comments');
  await returnToCanvas(admin);
  await click(admin, '设置');
  await admin.getByLabel('搜索账号').fill('远山');
  const account = admin.locator('.account-card:visible');
  await account.locator('.project-count').click();
  await account.getByRole('button', { name: '重置密码' }).click();
  const dialog = admin.getByRole('dialog');
  const replacement = '123';
  await dialog.getByLabel('新密码', { exact: true }).fill(replacement);
  await dialog.getByLabel('确认新密码', { exact: true }).fill(password);
  await click(admin, '确认重置');
  await dialog.getByText('两次输入的密码不一致').waitFor();
  await dialog.getByLabel('确认新密码', { exact: true }).fill(replacement);
  await click(admin, '确认重置');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await account.evaluate((card) => card.open));
  await member.reload();
  await member.getByLabel('账号', { exact: true }).fill('远山');
  await member.getByLabel('密码', { exact: true }).fill(replacement);
  await click(member, '登录');
  await click(member, '返回项目画布');
  await member.getByRole('button', { name: '退出', exact: true }).waitFor();
  const existingInvite = await admin.request.post(
    `${server.url}/api/projects/${projectB}/invites`,
    {
      data: { role: 'viewer' }
    }
  );
  const returning = await page();
  await returning.goto(`${server.url}/#invite=${(await existingInvite.json()).token}`);
  const accountInput = returning.getByLabel('账号', { exact: true });
  const passInput = returning.getByLabel('密码', { exact: true });
  await accountInput.fill('项目邀请用户');
  await click(returning, '使用已有账号');
  assert.equal(await returning.locator('dialog[open]').count(), 0);
  assert.equal(await accountInput.inputValue(), '项目邀请用户');
  await passInput.fill('wrong');
  await click(returning, '登录并加入');
  await returning.getByText('账号或密码有误').waitFor();
  await click(returning, '创建账号');
  assert.equal(await passInput.getAttribute('autocomplete'), 'new-password');
  assert.equal(await passInput.inputValue(), '');
  await click(returning, '使用已有账号');
  await passInput.fill(password);
  await click(returning, '登录并加入');
  await returning.getByText('项目邀请用户 · 访客', { exact: true }).waitFor();
  assert.equal(new URL(returning.url()).searchParams.get('project'), projectB);
  await member.getByRole('button', { name: '远山 · 申请改名' }).click();
  await member.getByLabel('新显示名').fill('远山美术');
  await click(member, '发送申请');
  await click(admin, '信箱');
  await admin.getByText('远山 → 远山美术', { exact: true }).waitFor();
  const requestSearch = dialog.getByRole('searchbox', { name: '搜索信箱' });
  await requestSearch.fill('不匹配的名字');
  await dialog.getByText('没有符合条件的结果').waitFor();
  await requestSearch.fill('美术');
  await dialog.getByText('远山 → 远山美术', { exact: true }).waitFor();
  for (const width of [1280, 360]) {
    await admin.setViewportSize({ width, height: 800 });
    // The inbox can replace this card during a live refresh. Measure one rendered instance.
    const { bounds, actions, title } = await dialog
      .getByRole('article')
      .locator('.name-request-actions')
      .evaluate((controls) => {
        const card = controls.closest('article');
        return {
          bounds: card.getBoundingClientRect().toJSON(),
          actions: controls.getBoundingClientRect().toJSON(),
          title: card.querySelector('h3').getBoundingClientRect().toJSON()
        };
      });
    assert.ok(actions.x > bounds.x && actions.x + actions.width < bounds.x + bounds.width);
    assert.ok(
      actions.y >= title.y + title.height && actions.y + actions.height < bounds.y + bounds.height
    );
  }
  await click(admin, '同意');
  await member.reload();
  await member.getByRole('button', { name: '远山美术 · 申请改名' }).waitFor();
  await dialog.waitFor({ state: 'hidden' });
  await admin.getByRole('button', { name: 'root · 修改显示名' }).click();
  await admin.getByLabel('新显示名').fill('工作台负责人');
  await click(dialog, '保存');
  await admin.getByRole('button', { name: '工作台负责人 · 修改显示名' }).waitFor();
  assert.deepEqual(errors, []);
});
