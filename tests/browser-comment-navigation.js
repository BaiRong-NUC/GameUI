import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkCommentNavigation({ admin, artist, dev, dir, click }) {
  const [adminName, artistName, devName] = await Promise.all(
    [admin, artist, dev].map(async (page) => {
      const response = await page.request.get(new URL('/api/session', page.url()).href);
      return (await response.json()).user.name;
    })
  );
  const version = dev.getByLabel('交付版本');
  const release = await version.inputValue();
  const boards = dev.getByLabel('画板', { exact: true });
  const boardId = Number(await boards.inputValue());
  const endpoint = new URL(`/api/releases/${release}/comments`, dev.url()).href;
  const details = await (await dev.request.get(endpoint.replace(/\/comments$/, ''))).json();
  const board = details.items.find((i) => i.id === boardId);
  const other = details.items.find((i) => i.kind === 'board' && i.id !== boardId);
  async function post(page, board, x, y, body) {
    const response = await page.request.post(endpoint, { data: { board, x, y, body } });
    assert.equal(response.status(), 201);
    return (await response.json()).id;
  }
  await post(admin, other.id, 1, 1, '仅在第二画板出现的作者');
  const body = '请核对导航图标的对齐位置';
  let target;
  for (let i = 0; i < 36; i++) {
    target = await post(
      i % 2 ? dev : artist,
      boardId,
      Math.round(board.width * (0.1 + (i % 6) * 0.15)),
      Math.round(board.height * (0.1 + Math.floor(i / 6) * 0.15)),
      body
    );
  }
  const all = (await (await dev.request.get(endpoint)).json()).filter((c) => c.board === boardId);
  const own = all.filter((c) => c.uid === all.at(-1).uid);
  assert.equal(all.length, 37);
  assert.equal(own.length, 19);
  const uid = String(own[0].uid);
  const filter = dev.getByLabel('按用户筛选');
  const pins = dev.locator('.pin');
  const rows = dev.locator('.comment-row');
  const pin = pins.filter({ hasText: /^37$/ });
  const row = dev.locator(`.comment-row[data-comment-id="${target}"]`);
  const preview = row.locator('.comment-preview');
  const surface = dev.locator('.surface');
  const background = (element) =>
    element.evaluate((node) => getComputedStyle(node).backgroundColor);
  let authorColor;
  async function checkVisible(expected) {
    const ids = (nodes) => nodes.map((node) => Number(node.dataset.commentId));
    assert.deepEqual(
      await rows.evaluateAll(ids),
      expected.map((c) => c.id)
    );
    assert.deepEqual(
      await pins.evaluateAll(ids),
      expected.map((c) => c.id)
    );
    assert.deepEqual(
      await pins.allTextContents(),
      expected.map((c) => String(all.indexOf(c) + 1))
    );
  }
  async function bounds() {
    return row.evaluate((node) => {
      const inspector = node.closest('.inspector').getBoundingClientRect();
      const r = node.getBoundingClientRect();
      return {
        top: r.top,
        bottom: r.bottom,
        min: Math.max(0, inspector.top),
        max: Math.min(innerHeight, inspector.bottom)
      };
    });
  }
  async function navigate(layout, filtered, key) {
    await filter.selectOption(String(all.find((c) => String(c.uid) !== uid).uid));
    await filter.selectOption(filtered ? uid : '');
    await checkVisible(filtered ? own : all);
    await dev.locator('.inspector-scroll').evaluate((n) => (n.scrollTop = 0));
    await pin.scrollIntoViewIfNeeded();
    const before = await bounds();
    assert.ok(before.top >= before.max, '目标行起初必须完全低于可读视口');
    assert.notEqual(await preview.getAttribute('aria-current'), 'true');
    const scene = `${layout}-${filtered ? 'filtered' : 'all'}`;
    await dev.screenshot({ path: path.join(dir, `comments-${scene}-before.png`) });
    const pan = () => surface.evaluate((n) => [n.dataset.panX, n.dataset.panY]);
    const position = await pan();
    if (key) await pin.press(key);
    else await pin.click();
    const after = await bounds();
    assert.ok(after.top >= after.min && after.bottom <= after.max, '目标行须完整进入可读视口');
    assert.equal(await preview.evaluate((n) => document.activeElement === n), true);
    assert.equal(await preview.getAttribute('aria-current'), 'true');
    assert.equal(await pin.getAttribute('aria-current'), 'true');
    assert.equal(await background(pin), authorColor);
    assert.equal(await background(row.locator('.comment-number')), authorColor);
    assert.equal(
      await dev
        .locator('.layer-box.annotation')
        .evaluate((n) => getComputedStyle(n).borderTopColor),
      authorColor
    );
    assert.deepEqual(await pan(), position);
    assert.equal(await dev.locator('.inspector textarea').count(), 0);
    await dev.screenshot({ path: path.join(dir, `comments-${scene}-after.png`) });
    console.log(scene, { target, before, after });
  }

  await dev.reload();
  await pin.waitFor();
  await dev.getByRole('tab', { name: '评论 37', exact: true }).click();
  assert.equal(await filter.inputValue(), '');
  authorColor = await background(pin);
  const colors = await rows
    .locator('.comment-number')
    .evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).backgroundColor));
  for (const [index, comment] of all.entries()) {
    assert.equal(colors[index] === authorColor, String(comment.uid) === uid);
  }
  assert.deepEqual(await filter.locator('option').allTextContents(), [
    '全部成员',
    devName,
    artistName
  ]);
  assert.equal(await rows.locator('.danger-action').count(), own.length);
  await click(dev, '标注');
  await navigate('desktop', false);
  await click(dev, '平移');
  await navigate('desktop', true);
  const start = await pin.boundingBox();
  const offset = () => surface.getAttribute('style');
  const beforeDrag = await offset();
  await dev.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await dev.mouse.down();
  await dev.mouse.move(start.x + 45, start.y + 20, { steps: 4 });
  await dev.mouse.up();
  assert.equal(await offset(), beforeDrag);
  await navigate('desktop-keyboard', true, 'Space');
  const size = dev.viewportSize();
  await dev.setViewportSize({ width: 390, height: 844 });
  await click(dev, '适配');
  assert.ok(
    (await dev.locator('.inspector').boundingBox()).y >=
      (await dev.locator('.viewport').boundingBox()).y + 330
  );
  await navigate('narrow', false);
  await navigate('narrow', true);
  await navigate('narrow-keyboard', true, 'Enter');

  // Remove an earlier visible comment, then the selected one, while the list is filtered.
  dev.once('dialog', (d) => d.accept());
  await rows.nth(1).locator('.comment-more').click();
  await rows.nth(1).locator('.danger-action').click();
  await dev.getByRole('button', { name: `定位第 36 条评论，${devName}` }).waitFor();
  const renumbered = dev.locator(`.pin[data-comment-id="${target}"]`);
  assert.equal(await renumbered.textContent(), '36');
  assert.equal(await renumbered.getAttribute('aria-current'), 'true');
  await renumbered.click();
  assert.equal(await preview.evaluate((n) => n === document.activeElement), true);
  dev.once('dialog', (d) => d.dismiss());
  await row.locator('.comment-more').click();
  await row.locator('.danger-action').click();
  assert.equal(await preview.getAttribute('aria-current'), 'true');
  dev.once('dialog', (d) => d.accept());
  await row.locator('.comment-more').click();
  await row.locator('.danger-action').click();
  await row.waitFor({ state: 'detached' });
  assert.equal(
    await dev
      .locator('.annotation, .inspector [aria-current=true], .pin[aria-current=true]')
      .count(),
    0
  );
  assert.equal(await filter.inputValue(), uid);
  await rows.last().locator('.comment-preview').click();
  await dev.locator('.layer-box.annotation').waitFor();

  await boards.selectOption(String(other.id));
  await filter.locator('option', { hasText: adminName }).waitFor({ state: 'attached' });
  assert.equal(await filter.inputValue(), '');
  assert.deepEqual(await filter.locator('option').allTextContents(), ['全部成员', adminName]);
  assert.equal(await rows.count(), 1);
  await post(dev, other.id, 2, 2, body);
  await boards.selectOption(String(boardId));
  await boards.selectOption(String(other.id));
  await dev.getByRole('tab', { name: /^评论/ }).click();
  await filter.selectOption(uid);
  await pins.click();
  dev.once('dialog', (d) => d.accept());
  await rows.locator('.comment-more').click();
  await rows.locator('.danger-action').click();
  await filter.locator(`option[value="${uid}"]`).waitFor({ state: 'detached' });
  assert.equal(await filter.inputValue(), '');
  assert.deepEqual(await rows.allTextContents(), [`1${adminName}仅在第二画板出现的作者`]);
  assert.deepEqual(await pins.allTextContents(), ['1']);
  await version.selectOption({ index: 1 });
  await dev.getByRole('tab', { name: '评论 0', exact: true }).click();
  await dev.getByText('选择「标注」后，点击或拖框写下评论。').waitFor();
  assert.deepEqual(await filter.locator('option').allTextContents(), ['全部成员']);
  assert.equal(await pins.count(), 0);
  await dev.setViewportSize(size);
  await version.selectOption(release);
  await boards.selectOption(String(boardId));
  await dev.locator('.pin').first().waitFor();
  await dev.getByRole('tab', { name: /^评论/ }).click();
}
