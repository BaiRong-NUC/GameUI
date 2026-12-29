import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { boardMoveFixture } from './scope-fixture.js';
import { service } from './service.js';

test('画板行命令、跨组粘贴和全局快捷键在普通 HTTP 下操作真实项目', async (t) => {
  const data = await mkdtempDisposable(path.join(tmpdir(), 'gameui-board-menu-'));
  const server = service(data.path);
  t.after(async () => {
    await server.stop();
    await data.remove();
  });
  await server.start();
  const browser = await chromium.launch({
    ...(process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }),
    args: ['--no-proxy-server', '--host-resolver-rules=MAP board-menu.test 127.0.0.1']
  });
  t.after(() => browser.close());
  const context = () =>
    browser.newContext({ baseURL: server.url, viewport: { width: 1280, height: 820 } });
  const admin = await context();
  async function post(who, route, options) {
    const response = await who.request.post('/api' + route, options);
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  await post(admin, '/setup', { data: { name: '菜单管理员', password: randomUUID() } });
  const project = await post(admin, '/projects', { data: { name: '画板菜单测试' } });
  const base = `/projects/${project.id}`;
  async function member(name, role) {
    const who = await context();
    const { token } = await post(admin, base + '/invites', { data: { role } });
    await post(who, `/invites/${token}/accept`, { data: { name, password: randomUUID() } });
    return who;
  }
  const artist = await member('画板美术', 'designer');
  const viewer = await member('访客', 'viewer');
  const team = await post(artist, base + '/groups', { data: { name: '美术分组' } });
  const folder = await post(admin, base + '/groups', { data: { name: '归档' } });
  const child = await post(admin, base + '/groups', {
    data: { name: '二级', parentId: folder.id }
  });
  const { pack, original } = await boardMoveFixture();
  const release = await post(admin, base + '/import', {
    multipart: {
      note: '菜单测试',
      archive: {
        name: '菜单.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(pack(['A', 'B'], 'A', original, 'full'))
      }
    }
  });
  await post(admin, `/releases/${release.id}/confirm`, { data: {} });
  assert.ok(
    (
      await admin.request.patch(`/api${base}/documents/${release.doc}/group`, {
        data: { groupId: team.id }
      })
    ).ok()
  );
  const docs = async (who = admin) =>
    (await who.request.get(`/api${base}/documents?canvas=1`)).json();
  const [a, b] = (await docs())[0].boards;
  async function openProject(who, groupId = team.id) {
    await who.addCookies(
      (await who.cookies()).map((cookie) => ({ ...cookie, domain: 'board-menu.test' }))
    );
    const page = await who.newPage();
    page.setDefaultTimeout(7000);
    const url = new URL(server.url);
    url.hostname = 'board-menu.test';
    url.searchParams.set('project', project.id);
    if (groupId) url.searchParams.set('group', groupId);
    await page.goto(url.href);
    await page.locator('.canvas-board-row').first().waitFor();
    assert.equal(await page.evaluate(() => window.isSecureContext), false);
    assert.equal(await page.evaluate(() => typeof crypto.randomUUID), 'undefined');
    return page;
  }
  const page = await openProject(admin);
  const choice = (where, label) => where.getByRole('button', { name: label, exact: true });
  const row = (who, id, group) =>
    who.locator(`.canvas-board-link[data-board-id="${id}"][data-board-group="${group}"]`);
  async function menuFor(who, id, group, keyboard = false) {
    const menu = who.locator(`#board-actions-${id}-${group ?? 'none'}`);
    const trigger = who.locator(`#board-actions-${id}-${group ?? 'none'}-trigger`);
    if (keyboard) await trigger.press('ArrowDown');
    else await trigger.click();
    await menu.waitFor();
    return menu;
  }
  async function command(endpoint, expected, act) {
    const refresh = page.waitForResponse((res) => res.url().includes(`${base}/documents?sort=`));
    const [response] = await Promise.all([
      page.waitForResponse((res) => new URL(res.url()).pathname === '/api' + base + '/' + endpoint),
      act()
    ]);
    assert.equal(response.request().method(), endpoint === 'canvas-boards' ? 'PUT' : 'POST');
    const payload = response.request().postDataJSON();
    if (endpoint === 'canvas-board-copies') {
      assert.match(payload.requestId, /^[a-f0-9]{32}$/);
      assert.deepEqual(payload, { requestId: payload.requestId, ...expected });
    } else if (expected.action === 'delete') {
      assert.match(payload.page.id, /^[a-f0-9]{64}$/);
      assert.ok(payload.page.generation >= 1);
      assert.deepEqual(payload, { ...expected, page: payload.page });
    } else assert.deepEqual(payload, expected);
    assert.ok(response.ok(), await response.text());
    await refresh;
    return response.json();
  }
  async function boardCommand(body, act) {
    const selected = (await docs())
      .flatMap((doc) => doc.boards)
      .filter((board) => body.ids.includes(board.id));
    const expected = Object.fromEntries(selected.map((board) => [board.id, board.stateToken]));
    return command('canvas-boards', { ...body, expected }, act);
  }
  const dialog = page.locator('#dialog[open]');
  const undoDelete = choice(page.locator('.canvas-dock'), '撤销删除');
  async function deleteAndRestore(ids, groupId, undo, checkDeleted) {
    await page.keyboard.press('Delete');
    const deleted = await boardCommand({ ids, action: 'delete' }, () =>
      choice(dialog, '删除').click()
    );
    assert.equal(deleted.updated, ids.length);
    assert.equal(typeof deleted.undoToken, 'string');
    assert.ok(deleted.undoToken.length > 0);
    for (const id of ids) {
      await row(page, id, groupId).waitFor({ state: 'detached' });
      await page.locator(`.doc-artboard[data-board-id="${id}"]`).waitFor({ state: 'detached' });
    }
    if (checkDeleted) await checkDeleted();
    await undoDelete.waitFor();
    const restored = await command(
      'canvas-boards',
      { action: 'restore', undoToken: deleted.undoToken },
      undo
    );
    assert.equal(restored.updated, ids.length);
    for (const id of ids) {
      await row(page, id, groupId).waitFor();
      await page.locator(`.doc-artboard[data-board-id="${id}"]`).waitFor();
    }
  }
  let m = await menuFor(page, a.id, team.id, true);
  await page.waitForFunction(() => document.activeElement.textContent === '重命名');
  assert.ok(await choice(m, '定位画板').isEnabled());
  assert.ok(await choice(m, '删除').isEnabled());
  await t.test('管理员画板行菜单移除三个文件级命令', async () => {
    const fileCommands = m.getByRole('button', {
      name: /^(打开设计文件|移动文件|删除文件)/,
      includeHidden: true
    });
    assert.deepEqual(await fileCommands.allTextContents(), []);
  });
  assert.equal(await choice(m, '粘贴').isDisabled(), true);
  assert.equal(await m.locator('.board-action-commands > hr').count(), 3);
  await page.keyboard.press('Enter');
  const name = page.getByLabel('名称', { exact: true });
  assert.deepEqual(
    await name.evaluate((input) => [input.value, input.selectionStart, input.selectionEnd]),
    ['A', 0, 1]
  );
  await name.fill('首页');
  await name.press('Control+a');
  await name.press('Control+c');
  await name.press('Delete');
  assert.equal(await name.inputValue(), '');
  const concurrent = await artist.request.put(`/api${base}/canvas-boards`, {
    data: { ids: [a.id], action: 'rename', name: '美术的新名称' }
  });
  assert.ok(concurrent.ok(), await concurrent.text());
  await name.fill('首页');
  const [conflict] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith('/canvas-boards')),
    name.press('Enter')
  ]);
  assert.equal(conflict.status(), 409);
  assert.deepEqual(conflict.request().postDataJSON().expected, { [a.id]: a.stateToken });
  await page.locator('#dialog .error').filter({ hasText: /刷新/ }).waitFor();
  assert.equal(await name.inputValue(), '首页');
  await choice(page, '刷新画板').click();
  await row(page, a.id, team.id).getByText('美术的新名称', { exact: true }).waitFor();
  m = await menuFor(page, a.id, team.id);
  await choice(m, '重命名').click();
  assert.equal(await name.inputValue(), '美术的新名称');
  await name.fill('首页');
  await boardCommand({ ids: [a.id], action: 'rename', name: '首页' }, () => name.press('Enter'));
  await row(page, a.id, team.id).getByText('首页', { exact: true }).waitFor();
  await page.getByRole('status').filter({ hasText: '画板已重命名' }).waitFor();

  m = await menuFor(page, a.id, team.id);
  await choice(m, '添加至分组').hover();
  const remote = await artist.request.put(`/api${base}/canvas-boards`, {
    data: { ids: [a.id], action: 'rename', name: '更新的首页' }
  });
  assert.ok(remote.ok(), await remote.text());
  const [groupConflict] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith('/canvas-boards')),
    choice(m, '未分组').click()
  ]);
  assert.equal(groupConflict.status(), 409);
  await page.getByRole('status').filter({ hasText: /刷新/ }).waitFor();
  await row(page, a.id, team.id).getByText('更新的首页', { exact: true }).waitFor();
  assert.equal(await row(page, a.id, null).count(), 0);

  m = await menuFor(page, a.id, team.id);
  await choice(m, '移动至分组').hover();
  await choice(m, '新建组').waitFor();
  await choice(m, '复制').hover();
  await choice(m, '新建组').waitFor({ state: 'hidden' });
  await choice(m, '添加至分组').hover();
  const groups = m.locator('.board-action-submenu:popover-open');
  const box = await groups.boundingBox(),
    parent = await m.boundingBox();
  const anchor = await page.locator(`#board-actions-${a.id}-${team.id}-trigger`).boundingBox();
  assert.ok(Math.abs(parent.x - anchor.x) <= 1);
  assert.ok(box.x >= parent.x + parent.width - 10);
  const from = await choice(m, '添加至分组').boundingBox();
  await page.mouse.move(box.x + 12, from.y + from.height / 2, { steps: 15 });
  assert.ok(await groups.isVisible());
  await choice(groups, '归档').hover();
  await boardCommand({ ids: [a.id], action: 'add', groupId: child.id }, () =>
    choice(m, '二级').click()
  );
  await page.locator(`[data-group="${folder.id}"]`).click();
  await page.locator(`[data-group="${child.id}"]`).click();
  await row(page, a.id, child.id).waitFor();
  assert.equal(await page.locator(`[id="board-actions-${a.id}-${child.id}"]`).count(), 1);
  await row(page, a.id, team.id).click();
  await row(page, b.id, team.id).click({ modifiers: ['Control'] });
  m = await menuFor(page, a.id, child.id);
  assert.equal(await choice(m, '重命名').isDisabled(), true);
  assert.equal(await choice(m, '通知项目成员').isDisabled(), true);
  await choice(m, '删除').hover();
  assert.deepEqual(
    await choice(m, '删除').evaluate((button) => [
      getComputedStyle(button).color,
      getComputedStyle(button).backgroundColor
    ]),
    ['rgb(223, 53, 70)', 'rgb(242, 243, 245)']
  );
  await choice(m, '复制').click();
  m = await menuFor(page, a.id, child.id);
  const pasted = await command(
    'canvas-board-copies',
    { ids: [a.id, b.id], groupId: child.id },
    () => choice(m, '粘贴').click()
  );
  assert.equal(pasted.boards.length, 2);
  for (const copy of pasted.boards) await row(page, copy.id, child.id).waitFor();
  await row(page, a.id, team.id).click();
  await page.keyboard.press('Meta+c');
  await row(page, a.id, child.id).focus();
  // Commit both attempts on the real server, then drop their responses at the browser.
  const dropped = [];
  const copies = '**/canvas-board-copies';
  await page.route(copies, async (route) => {
    const payload = route.request().postDataJSON();
    const upstream = await admin.request.post(`/api${base}/canvas-board-copies`, { data: payload });
    dropped.push({
      requestId: payload.requestId,
      status: upstream.status(),
      result: await upstream.json()
    });
    await route.abort('connectionreset');
  });
  await page.keyboard.press('Control+v');
  await page.getByRole('status').filter({ hasText: '未收到粘贴确认' }).waitFor();
  assert.deepEqual(
    dropped.map((attempt) => attempt.status),
    [201, 200]
  );
  assert.equal(dropped[0].requestId, dropped[1].requestId);
  assert.deepEqual(dropped[0].result, dropped[1].result);
  await page.unroute(copies);
  await row(page, a.id, child.id).focus();
  // A collaborator's update redraws both the project and its file tree.
  await post(admin, base + '/groups', { data: { name: '协作刷新' } });
  await page.getByRole('button', { name: '协作刷新', exact: true }).waitFor();
  assert.ok(await row(page, a.id, child.id).evaluate((node) => node === document.activeElement));
  const single = await command(
    'canvas-board-copies',
    { ids: [a.id], groupId: child.id, requestId: dropped[0].requestId },
    () => page.keyboard.press('Control+v')
  );
  assert.deepEqual(single, dropped[0].result);
  await row(page, a.id, child.id).focus();
  const nextPaste = await command('canvas-board-copies', { ids: [a.id], groupId: child.id }, () =>
    page.keyboard.press('Meta+v')
  );
  assert.notDeepEqual(nextPaste.ids, single.ids);
  await row(page, single.ids[0], child.id).click();
  await page.keyboard.press('Control+c');
  await row(page, b.id, team.id).focus();
  await command('canvas-board-copies', { ids: single.ids, groupId: team.id }, () =>
    page.keyboard.press('Meta+v')
  );

  await row(page, pasted.ids[0], child.id).click();
  await row(page, pasted.ids[1], child.id).click({ modifiers: ['Control'] });
  m = await menuFor(page, pasted.ids[0], child.id);
  await choice(m, '删除').click();
  await dialog.getByText('确定删除选中的 2 个画板？').waitFor();
  await choice(dialog, '取消').click();
  await deleteAndRestore(pasted.ids, child.id, () => page.keyboard.press('Control+z'));

  await row(page, b.id, team.id).click();
  m = await menuFor(page, b.id, team.id);
  await choice(m, '移动至分组').press('ArrowRight');
  await choice(m, '新建组').press('ArrowLeft');
  await choice(m, '新建组').waitFor({ state: 'hidden' });
  await choice(m, '移动至分组').press('Enter');
  await choice(m, '新建组').click();
  await name.fill('新建归档');
  const newGroup = await boardCommand(
    { ids: [b.id], action: 'move', newGroupName: '新建归档' },
    () => name.press('Enter')
  );
  const groupFilter = page.locator(`[data-canvas-group="${newGroup.groupId}"]`);
  const cards = page.locator('.doc-artboard');
  await groupFilter.click();
  await row(page, b.id, newGroup.groupId).waitFor();
  await page.getByRole('heading', { name: '新建归档', exact: true }).waitFor();
  const total = (await docs()).flatMap((doc) => doc.boards).length;
  let verifyReload = true;
  for (const undo of [() => undoDelete.click(), () => page.keyboard.press('Meta+z')]) {
    assert.equal(await cards.count(), total);
    assert.equal(await page.locator('.doc-artboard.in-folder').count(), 1);
    await row(page, b.id, newGroup.groupId).click();
    assert.equal(new URL(page.url()).searchParams.has('group'), false);
    await deleteAndRestore([b.id], newGroup.groupId, undo, async () => {
      await groupFilter.click();
      await page.locator('.canvas-heading').getByText('0 个画板').waitFor();
      assert.equal(await cards.count(), total - 1);
      assert.equal(await page.locator('.canvas-folder-frame').isVisible(), false);
      assert.equal(new URL(page.url()).searchParams.get('group'), String(newGroup.groupId));
      if (verifyReload) {
        verifyReload = false;
        const resumed = page.waitForResponse(
          (r) => r.url().endsWith('/canvas-undo') && r.request().postDataJSON()?.action === 'resume'
        );
        await page.reload();
        assert.ok((await resumed).ok());
      }
    });
    assert.equal(new URL(page.url()).searchParams.get('group'), String(newGroup.groupId));
  }
  await groupFilter.click();
  m = await menuFor(page, b.id, newGroup.groupId);
  await choice(m, '添加至分组').click();
  await choice(m, '新建组').click();
  await name.fill('同时归档');
  const added = await boardCommand({ ids: [b.id], action: 'add', newGroupName: '同时归档' }, () =>
    name.press('Enter')
  );
  await page.locator(`[data-group="${added.groupId}"]`).click();
  await row(page, b.id, added.groupId).waitFor();

  await page.setViewportSize({ width: 320, height: 560 });
  await page.locator('.file-drawer-trigger').click();
  m = await menuFor(page, b.id, newGroup.groupId);
  await choice(m, '添加至分组').click();
  await choice(m, '返回').click();
  await choice(m, '移动至分组').click();
  const mobile = await m.locator('.board-action-submenu:popover-open').boundingBox();
  assert.ok(mobile.x >= 0 && mobile.x + mobile.width <= 320 && mobile.y + mobile.height <= 560);
  await boardCommand({ ids: [b.id], action: 'move', groupId: team.id }, () =>
    choice(m, '美术分组').click()
  );
  await page.locator(`[data-canvas-group="${team.id}"]`).click();
  await row(page, b.id, team.id).waitFor({ state: 'attached' });

  const artistPage = await openProject(artist);
  const artistBoard = (await docs(artist))
    .find((doc) => doc.id === release.doc)
    .boards.find((board) => board.id === a.id);
  assert.ok(artistBoard.canEdit && !artistBoard.canDelete);
  await row(artistPage, a.id, team.id).click();
  m = await menuFor(artistPage, a.id, team.id);
  assert.equal(await choice(m, '重命名').isEnabled(), true);
  assert.equal(await choice(m, '删除').isDisabled(), true);
  await artistPage.keyboard.press('Delete');
  assert.equal(await artistPage.locator('#dialog[open]').count(), 0);
  await choice(m, '通知项目成员').click();
  await artistPage.getByRole('checkbox', { name: '菜单管理员' }).check();
  const [sent] = await Promise.all([
    artistPage.waitForResponse((res) => res.url().endsWith('/board-notifications')),
    choice(artistPage, '发送通知').click()
  ]);
  assert.ok(sent.ok(), await sent.text());
  assert.equal(sent.request().postDataJSON().board, a.id);
  m = await menuFor(artistPage, a.id, team.id);
  await choice(m, '复制').click();
  await artistPage.locator(`[data-group="${folder.id}"]`).click();
  await artistPage.locator(`[data-group="${child.id}"]`).click();
  m = await menuFor(artistPage, a.id, child.id);
  assert.ok(await choice(m, '粘贴').isDisabled());
  await artistPage.keyboard.press('Escape');
  m = await menuFor(artistPage, a.id, team.id);
  const [ownedCopy] = await Promise.all([
    artistPage.waitForResponse((res) => res.url().endsWith('/canvas-board-copies')),
    choice(m, '粘贴').click()
  ]);
  assert.equal(ownedCopy.status(), 201);
  const [ownedId] = (await ownedCopy.json()).ids;
  await row(artistPage, ownedId, team.id).click();
  m = await menuFor(artistPage, ownedId, team.id);
  assert.ok(await choice(m, '删除').isEnabled());
  await artistPage.keyboard.press('Escape');
  await row(artistPage, a.id, team.id).click({ modifiers: ['Control'] });
  m = await menuFor(artistPage, ownedId, team.id);
  assert.ok(await choice(m, '删除').isDisabled());
  await artistPage.keyboard.press('Escape');
  await artistPage.keyboard.press('Delete');
  assert.equal(await artistPage.locator('#dialog[open]').count(), 0);
  // Legacy projections omit stateToken. Keep the original atomic request format for them.
  await artistPage.route('**/documents?canvas=1', async (route) => {
    const list = await docs(artist);
    for (const doc of list) for (const board of doc.boards) delete board.stateToken;
    await route.fulfill({ json: list });
  });
  await artistPage.reload();
  await artistPage.locator(`[data-canvas-group="${team.id}"]`).click();
  m = await menuFor(artistPage, b.id, team.id);
  await choice(m, '重命名').click();
  const legacyName = artistPage.getByLabel('名称', { exact: true });
  await legacyName.fill('兼容旧数据');
  const [legacy] = await Promise.all([
    artistPage.waitForResponse((res) => res.url().endsWith('/canvas-boards')),
    legacyName.press('Enter')
  ]);
  assert.ok(legacy.ok(), await legacy.text());
  assert.deepEqual(legacy.request().postDataJSON(), {
    ids: [b.id],
    action: 'rename',
    name: '兼容旧数据'
  });
  const guest = await openProject(viewer);
  await row(guest, b.id, team.id).click();
  m = await menuFor(guest, a.id, team.id);
  for (const label of [
    '通知项目成员',
    '重命名',
    '移动至分组',
    '添加至分组',
    '复制',
    '粘贴',
    '删除'
  ])
    assert.ok(await choice(m, label).isDisabled());
  assert.ok(await choice(m, '定位画板').isEnabled());
  await choice(m, '定位画板').click();
  await row(guest, a.id, team.id).and(guest.locator('[aria-pressed="true"]')).waitFor();
  await t.test('返回项目库立即清理，关闭标签页进入一分钟回收期', async () => {
    for (const closeTab of [false, true]) {
      const group = await post(admin, base + '/groups', {
        data: { name: closeTab ? '关闭标签页' : '离开画布' }
      });
      const draft = await post(admin, base + '/import', {
        multipart: {
          groupId: String(group.id),
          note: '回收测试',
          archive: {
            name: '回收.zip',
            mimeType: 'application/zip',
            buffer: Buffer.from(pack(['A'], 'A', original, 'full'))
          }
        }
      });
      const id = (await docs()).find((d) => d.id === draft.doc).boards[0].id;
      const tab = await openProject(admin, group.id);
      await row(tab, id, group.id).click();
      await tab.keyboard.press('Delete');
      await choice(tab.locator('#dialog[open]'), '删除').click();
      await choice(tab.locator('.canvas-dock'), '撤销删除').waitFor();
      using db = new DatabaseSync(path.join(data.path, 'studio.sqlite'));
      const lease = () =>
        db
          .prepare(
            'SELECT p.* FROM canvas_undo_pages p JOIN canvas_undo_targets t ON t.page=p.id WHERE t.release=?'
          )
          .get(draft.id);
      assert.equal(lease().closing, 0);
      if (closeTab) {
        await tab.close({ runBeforeUnload: true });
        for (let i = 0; i < 60 && !lease()?.closing; i++) await delay(100);
        const closing = lease();
        assert.equal(closing.closing, 1);
        assert.ok(closing.expires > Date.now() + 50_000 && closing.expires <= Date.now() + 60_000);
        db.prepare('UPDATE canvas_undo_pages SET expires=0 WHERE id=?').run(closing.id);
      } else {
        const leaving = tab.waitForResponse(
          (r) => r.url().endsWith('/canvas-undo') && r.request().postDataJSON().action === 'leave'
        );
        await tab.getByRole('button', { name: '返回项目库' }).click();
        assert.ok((await leaving).ok());
      }
      for (let i = 0; i < 75 && lease(); i++) await delay(100);
      assert.equal(lease(), undefined);
      assert.ok(!(await docs()).some((d) => d.id === draft.doc));
    }
  });
});
