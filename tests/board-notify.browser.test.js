import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempDisposable, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { service } from './service.js';
import { boardMoveFixture } from './scope-fixture.js';

test('指定成员的画板通知、草稿共享、去重和收件箱直达', async (t) => {
  const data = await mkdtempDisposable(path.join(tmpdir(), 'gameui-board-notify-'));
  const server = service(data.path);
  t.after(async () => {
    await server.stop();
    await data.remove();
  });
  await server.start();
  const browser = await chromium.launch(
    process.env.GAMEUI_BROWSER
      ? { executablePath: process.env.GAMEUI_BROWSER }
      : { channel: 'msedge' }
  );
  t.after(() => browser.close());
  const context = () => browser.newContext({ baseURL: server.url });
  const admin = await context();
  const post = async (who, route, options = {}) => {
    const res = await who.request.post('/api' + route, options);
    assert.ok(res.ok(), await res.text());
    return res.json();
  };
  const inbox = async (user) => (await user.request.get('/api/me/design-updates')).json();
  await post(admin, '/setup', { data: { name: '通知管理员', password: randomUUID() } });
  const project = await post(admin, '/projects', { data: { name: '通知验收' } });
  const other = await post(admin, '/projects', { data: { name: '其他项目' } });
  const base = `/projects/${project.id}`;
  async function member(name, role, pid = project.id) {
    const who = await context();
    const { token } = await post(admin, `/projects/${pid}/invites`, { data: { role } });
    await post(who, `/invites/${token}/accept`, { data: { name, password: randomUUID() } });
    const { user } = await (await who.request.get('/api/session')).json();
    return { who, id: user.id };
  }
  const artist = await member('美术甲', 'designer');
  const dev = await member('研发乙', 'developer');
  const viewer = await member('访客丙', 'viewer');
  const outsider = await member('外部成员', 'designer', other.id);
  const { pack, original } = await boardMoveFixture();
  const release = await post(admin, base + '/import', {
    multipart: {
      note: '草稿',
      archive: {
        name: 'notify.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(pack(['A', 'B'], 'A', original, 'full'))
      }
    }
  });
  const roster = await (await admin.request.get('/api' + base)).json();
  const listDocs = async () =>
    (await admin.request.get('/api' + base + '/documents?canvas=1')).json();
  let [doc] = await listDocs();
  const board = doc.boards.find((b) => b.name === 'B');
  await t.test('研发和访客可以在草稿画板评论，不能下载或修改草稿', async () => {
    const sliceBoard = doc.boards.find((b) => b.name === 'A');
    for (const member of [dev, viewer]) {
      const page = await member.who.newPage();
      await page.goto(`/?project=${project.id}&doc=${doc.id}&version=${release.id}&tab=compare`);
      await page.locator('.release-meta .draft').waitFor();
      const link = page.getByRole('link', { name: '下载草稿 V1 切图包' });
      assert.equal(await link.count(), 0);
      assert.equal(await page.getByRole('button', { name: '更多草稿操作' }).count(), 0);
      await page.goto(
        `/?project=${project.id}&doc=${doc.id}&version=${release.id}&board=${sliceBoard.id}`
      );
      await page.getByRole('button', { name: '添加评论 (N)' }).waitFor();
      await page.getByRole('button', { name: '切图预览' }).click();
      await page
        .locator('.slice-workspace')
        .getByText(
          member === dev
            ? '因为此版本未发布，暂时只能预览切图。发布后可下载。'
            : '因为此版本未发布，当前显示草稿预览。访客仅可预览切图。'
        )
        .waitFor();
      assert.equal(await page.locator('.review-slices a[download]').count(), 0);
      await page.close();
    }
  });
  const payload = {
    release: release.id,
    doc: doc.id,
    board: board.id,
    note: '草稿附言',
    recipients: [artist.id],
    requestId: randomUUID().replaceAll('-', '')
  };
  const send = (who, data, route = base) =>
    who.request.post(`/api${route}/board-notifications`, { data });
  const sender = await admin.newPage();
  const peer = await artist.who.newPage();
  await Promise.all([sender.goto('/'), peer.goto('/')]);
  await sender.getByRole('button', { name: '信箱', exact: true }).waitFor();
  const open = () =>
    sender.evaluate(
      async ([p, d, b]) =>
        (await import('/project-files/board-notify.js')).notifyBoardMembers(p, d, b),
      [roster, doc, board]
    );
  await open();
  assert.ok(await sender.getByRole('checkbox', { name: '研发乙' }).isEnabled());
  assert.ok(await sender.getByRole('checkbox', { name: '访客丙' }).isEnabled());
  assert.equal(await sender.getByRole('checkbox', { name: '通知管理员' }).count(), 0);
  assert.equal(await sender.getByRole('checkbox', { name: '外部成员' }).count(), 0);
  assert.equal(await sender.getByRole('button', { name: '发送通知' }).isEnabled(), false);
  await sender.getByRole('button', { name: '取消' }).click();
  for (const [who, data, route, status] of [
    [admin, { ...payload, recipients: [artist.id, outsider.id] }, base, 403],
    [admin, { ...payload, recipients: [outsider.id] }, base, 403],
    [admin, { ...payload, recipients: [] }, base, 400],
    [admin, { ...payload, board: 999999 }, base, 404],
    [admin, payload, `/projects/${other.id}`, 404],
    [viewer.who, payload, base, 403],
    [dev.who, { ...payload, recipients: [dev.id] }, base, 403],
    [outsider.who, payload, base, 403]
  ])
    assert.equal((await send(who, data, route)).status(), status);
  assert.deepEqual(await inbox(artist.who), []);
  assert.equal((await send(admin, payload)).status(), 200);
  assert.equal((await send(admin, payload)).status(), 200);
  assert.equal((await send(admin, { ...payload, note: '内容改变' })).status(), 409);
  assert.equal((await inbox(artist.who)).length, 1);
  const role = async (role) =>
    assert.ok(
      (await admin.request.patch(`/api${base}/members/${artist.id}`, { data: { role } })).ok()
    );
  await role('viewer');
  assert.equal((await inbox(artist.who))[0].canView, true);
  assert.equal((await artist.who.request.get('/api/releases/' + release.id)).status(), 200);
  await role('designer');
  await post(admin, `/releases/${release.id}/confirm`, { data: {} });
  [doc] = await listDocs();

  await peer.getByRole('button', { name: '信箱', exact: true }).click();
  await peer.getByText('草稿附言').waitFor();
  await open();
  await sender.getByRole('checkbox', { name: '美术甲' }).check();
  await sender.getByRole('checkbox', { name: '研发乙' }).check();
  const note = '请查看第二张画板\n<修改说明>';
  await sender.getByRole('textbox', { name: '附言（选填）' }).fill(note);
  await sender.getByRole('button', { name: '发送通知' }).click();
  await sender.getByText('画板通知已发送给 2 位成员').waitFor();
  const card = peer.locator('.workspace-inbox article').filter({ hasText: '请查看第二张画板' });
  await card.getByRole('link', { name: '查看画板' }).click({ timeout: 10000 });
  await peer.locator('.review-surface > img[alt="B"]').waitFor();
  const params = new URL(peer.url()).searchParams;
  for (const [key, value] of Object.entries({
    project: project.id,
    doc: doc.id,
    version: release.id,
    board: board.id
  }))
    assert.equal(params.get(key), String(value));
  assert.deepEqual(
    (await inbox(dev.who)).map((n) => [n.boardName, n.note]),
    [['B', note]]
  );
  assert.deepEqual(await inbox(viewer.who), []);
  assert.deepEqual(await inbox(outsider.who), []);
  assert.equal((await send(viewer.who, payload)).status(), 403);
  const plain = {
    ...payload,
    recipients: [viewer.id, viewer.id],
    requestId: randomUUID().replaceAll('-', '')
  };
  delete plain.note;
  assert.equal((await send(dev.who, plain)).status(), 200);
  assert.deepEqual(
    (await inbox(viewer.who)).map((n) => [n.sender, n.note]),
    [['研发乙', '']]
  );

  await t.test('访客组合搜索和筛选，取消或删除自己的通知，重发保留其他收件人的副本', async () => {
    const shared = {
      ...payload,
      recipients: [viewer.id, artist.id],
      note: '验收 Match',
      requestId: randomUUID().replaceAll('-', '')
    };
    assert.equal((await send(admin, shared)).status(), 200);
    const otherBase = `/projects/${other.id}`;
    await post(admin, otherBase + '/members', { data: { uid: viewer.id, role: 'viewer' } });
    const otherRelease = await post(admin, otherBase + '/import', {
      multipart: {
        archive: {
          name: 'other.zip',
          mimeType: 'application/zip',
          buffer: Buffer.from(pack(['A'], 'A', original, 'full'))
        }
      }
    });
    const [otherDoc] = await (
      await admin.request.get('/api' + otherBase + '/documents?canvas=1')
    ).json();
    assert.equal(
      (
        await send(
          admin,
          {
            ...shared,
            doc: otherDoc.id,
            release: otherRelease.id,
            board: otherDoc.boards[0].id,
            recipients: [viewer.id],
            requestId: randomUUID().replaceAll('-', '')
          },
          otherBase
        )
      ).status(),
      200
    );
    const page = await viewer.who.newPage();
    await page.setViewportSize({ width: 360, height: 720 });
    const mailbox = page.getByRole('dialog');
    const openInbox = () => page.getByRole('button', { name: '信箱', exact: true }).click();
    await page.goto('/');
    await openInbox();
    const cards = mailbox.getByRole('article');
    await cards.nth(2).waitFor();
    await mailbox.getByLabel('按项目筛选').selectOption(String(project.id));
    assert.equal(await cards.count(), 2);
    await mailbox.getByLabel('按发送人筛选').selectOption({ label: '研发乙' });
    assert.equal(await cards.count(), 1);
    const search = mailbox.getByRole('searchbox', { name: '搜索信箱' });
    await search.fill('MaTcH');
    await mailbox.getByText('没有符合条件的结果').waitFor();
    await mailbox.getByRole('button', { name: '清除筛选' }).click();
    assert.equal(await cards.count(), 3);
    await search.fill('  MATCH   通知验收  ');
    await cards.getByText('验收 Match').waitFor();
    assert.equal(await cards.count(), 1);
    const dismiss = cards.getByRole('button', { name: '删除通知' });
    await dismiss.click();
    const prompt = page.getByRole('alertdialog', { name: '删除这条通知？' });
    await prompt.getByText('验收 Match').waitFor();
    const cancel = prompt.getByRole('button', { name: '取消' });
    assert.ok(await cancel.evaluate((node) => node === document.activeElement));
    assert.ok(await prompt.evaluate((node) => node.scrollWidth <= node.clientWidth));
    await cancel.click();
    await prompt.waitFor({ state: 'detached' });
    assert.ok(await dismiss.evaluate((node) => node === document.activeElement));
    assert.equal(await cards.count(), 1);
    await dismiss.click();
    await page.keyboard.press('Escape');
    await prompt.waitFor({ state: 'detached' });
    assert.equal(await search.inputValue(), '  MATCH   通知验收  ');
    await dismiss.click();
    const confirm = prompt.getByRole('button', { name: '确认删除' });
    await page.route(
      '**/api/me/design-updates/*',
      (route) => route.fulfill({ status: 503, json: { error: '暂时无法删除' } }),
      { times: 1 }
    );
    await confirm.click();
    await prompt.getByText('暂时无法删除').waitFor();
    await confirm.click();
    await mailbox.getByText('没有符合条件的结果').waitFor();
    assert.equal((await send(admin, shared)).status(), 200);
    assert.ok((await inbox(artist.who)).some((n) => n.note === shared.note));
    await page.reload();
    await openInbox();
    await cards.nth(1).waitFor();
    assert.equal(await cards.count(), 2);
    await page.close();
  });

  await t.test('弹窗打开后软删画板会拒绝新通知，已发送的历史通知仍可追溯', async () => {
    const before = await inbox(artist.who);
    const historicalUrl = peer.url();
    await open();
    await sender.getByRole('checkbox', { name: '美术甲' }).check();
    await sender.getByRole('textbox', { name: '附言（选填）' }).fill('过期弹窗的新通知');
    const deleted = await admin.request.put(`/api${base}/canvas-boards`, {
      data: { ids: [board.id], action: 'delete' }
    });
    assert.ok(deleted.ok(), await deleted.text());
    assert.deepEqual(
      (await listDocs())[0].boards.map((b) => b.name),
      ['A']
    );
    const [response] = await Promise.all([
      sender.waitForResponse((res) => res.url().endsWith('/board-notifications')),
      sender.getByRole('button', { name: '发送通知' }).click()
    ]);
    assert.equal(response.status(), 404);
    await sender.getByRole('dialog').getByText('画板已从画布移除，请刷新后重新选择').waitFor();
    assert.equal((await send(admin, payload)).status(), 200);
    assert.deepEqual(await inbox(artist.who), before);

    const newer = await post(admin, base + '/import', {
      multipart: {
        doc: String(doc.id),
        base: String(release.id),
        note: '后续交付',
        archive: {
          name: 'next.zip',
          mimeType: 'application/zip',
          buffer: Buffer.from(pack(['A'], 'A', original, 'full'))
        }
      }
    });
    assert.notEqual(newer.id, release.id);
    await peer.goto(historicalUrl);
    await peer.locator('.review-surface > img[alt="B"]').waitFor();
    assert.equal(new URL(peer.url()).searchParams.get('version'), String(release.id));
  });

  assert.ok((await admin.request.delete(`/api${base}/members/${dev.id}`)).ok());
  assert.deepEqual(await inbox(dev.who), []);

  await t.test('插件更新通知覆盖所有启用账号，重启去重，每人独立已读和删除', async () => {
    const accounts = [admin, artist.who, viewer.who, dev.who, outsider.who];
    for (const who of accounts) for (const page of who.pages()) await page.close();
    await server.stop();
    // Simulate the first deployment of plugin announcements on an existing workspace.
    const db = new DatabaseSync(path.join(data.path, 'studio.sqlite'));
    db.exec('DELETE FROM plugin_updates');
    db.close();
    await server.start();
    const messages = async (who) => {
      const response = await who.request.get(server.url + '/api/me/design-updates');
      return (await response.json()).filter((item) => item.pluginVersion);
    };
    const { version, minVersion } = await (
      await admin.request.get(server.url + '/api/photoshop/plugin')
    ).json();
    assert.ok(version);
    assert.equal(minVersion, '24.0.0');
    for (const who of accounts) {
      const entries = await messages(who);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].pluginVersion, version);
      assert.equal(entries[0].isRead, false);
    }
    const page = await dev.who.newPage();
    await page.goto(server.url);
    await page.locator('.inbox-trigger.has-unread').click();
    const message = page.locator('.inbox-item').filter({ hasText: `PS 插件 v${version}` });
    const note = await message.locator('.inbox-note').innerText();
    assert.match(note, /Photoshop 2023.*预览导出/);
    assert.match(note, /测试连接/);
    assert.match(note, /防火墙.*Photoshop\.exe.*出站规则/);
    assert.ok(note.includes(new URL(server.url).host));
    assert.match(note, /GameUI-Delivery.*Plug-ins.*启动 Photoshop/);
    await page.getByRole('button', { name: '下载最新版插件' }).click();
    await page.getByRole('dialog').getByText(`v${version}`).waitFor();
    await page.getByText('Photoshop 2023（24.0）或更高版本').waitFor();
    for (const format of ['zip', 'ccx']) {
      const link = page.getByRole('link', { name: `下载 ${format.toUpperCase()}` });
      assert.equal(
        await link.getAttribute('href'),
        `/photoshop/GameUI-Delivery.${format}?v=${version}`
      );
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
      assert.deepEqual(
        await readFile(await download.path()),
        await readFile(`public/photoshop/GameUI-Delivery.${format}`)
      );
    }
    await page.locator('.inbox-trigger.has-unread').waitFor({ state: 'detached' });
    assert.equal((await messages(dev.who))[0].isRead, true);
    await page.close();
    const job = (await messages(artist.who))[0].job;
    const url = `${server.url}/api/me/design-updates/${encodeURIComponent(job)}`;
    assert.ok((await artist.who.request.delete(url)).ok());
    await server.stop();
    await server.start();
    assert.deepEqual(await messages(artist.who), []);
    assert.equal((await messages(dev.who))[0].isRead, true);
    assert.equal((await messages(viewer.who)).length, 1);
    assert.equal((await messages(viewer.who))[0].isRead, false);
  });

  await t.test('工作台公告跨项目送达启用账号，实时提示且重发保留已读和删除状态', async () => {
    const job = 'workspace:unity-center';
    const title = 'Unity 布局已改用居中锚点';
    const note = '锚点居中后，图层在画板上的位置和尺寸保持一致。';
    const messages = async (who) => {
      const response = await who.request.get(server.url + '/api/me/design-updates');
      return (await response.json()).filter((item) => item.job === job);
    };
    const page = await dev.who.newPage();
    await page.goto(server.url);
    await page.locator('.inbox-trigger:not(.has-unread)').waitFor();
    const db = new DatabaseSync(path.join(data.path, 'studio.sqlite'));
    try {
      db.prepare('UPDATE users SET removed=1 WHERE id=?').run(viewer.id);
      const publish = () =>
        db
          .prepare(
            `INSERT INTO workspace_updates(job,title,note,created) VALUES(?,?,?,?)
             ON CONFLICT(job) DO NOTHING`
          )
          .run(job, title, note, new Date().toISOString());
      assert.equal(publish().changes, 1);
      const recipients = db.prepare('SELECT uid FROM workspace_recipients WHERE job=?').all(job);
      assert.equal(recipients.length, 4);
      assert.ok(!recipients.some(({ uid }) => uid === viewer.id));
      for (const who of [admin, artist.who, dev.who, outsider.who]) {
        const entries = await messages(who);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].isRead, false);
      }
      await page.locator('.inbox-trigger.has-unread').click();
      const card = page.locator('.inbox-item').filter({ hasText: title });
      assert.equal(await card.locator('h3').innerText(), title);
      assert.equal(await card.locator('.inbox-note').innerText(), note);
      assert.equal(await card.locator('.inbox-actions').innerText(), '删除通知');
      await page.locator('.inbox-trigger.has-unread').waitFor({ state: 'detached' });
      assert.equal((await messages(dev.who))[0].isRead, true);
      await card.getByRole('button', { name: '删除通知' }).click();
      await page.getByRole('button', { name: '确认删除' }).click();
      await card.waitFor({ state: 'detached' });
      assert.equal(publish().changes, 0);
      assert.deepEqual(await messages(dev.who), []);
      assert.equal((await messages(artist.who))[0].isRead, false);
    } finally {
      db.close();
      await page.close();
    }
  });
});
