import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import sharp from 'sharp';
import { service } from './service.js';
import { designMeasurements } from '../public/boards/design-measurements.js';
import { applyBoardScales, readDesignScale } from '../server/imports/design-scale.js';
import { fillLegacyBoardFrames } from '../server/releases/partial-boards.js';
import { restoreInspection } from '../tool/restore-inspection.mjs';

test('历史插件交付从原清单恢复紧贴和框选标记，保留普通层与辅助框的未标记状态', async () => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'slice-marks-'));
  const slices = [
    { layerId: 1, name: '-h-按钮' },
    { layerId: 2, name: '-s-面板', type: 'group' },
    { layerId: 3, name: '-slice-', type: 'shape' },
    { layerId: 4, name: '文字' },
    { layerId: 5, name: '图标', marked: true, mode: 'tight' }
  ];
  const manifest = { artboards: [{ id: '10', width: 20, height: 20, slices }] };
  const filename = path.join(dir, 'delivery.zip');
  await fs.writeFile(filename, zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)) }));
  const items = [
    { kind: 'archive', documentId: 'old', id: 9, number: 2 },
    { kind: 'board', key: '10' },
    ...slices.map((s) => ({ kind: 'slice', key: String(s.layerId), board: '10' }))
  ];
  items.at(-1).marked = true;
  await fillLegacyBoardFrames({ all: () => [{ hash: 'zip' }], blob: () => filename }, items);
  assert.deepEqual(
    items.slice(2).map((item) => item.marked),
    [true, true, false, false, true]
  );
  assert.deepEqual(
    items.slice(2).map((i) => i.mode),
    ['tight', 'frame', undefined, undefined, 'tight']
  );
});

test('设计标注按来源倍率换算，老版本使用原始像素', () => {
  const ios = designMeasurements(readDesignScale({ platform: 'ios', factor: 2 }));
  assert.equal(ios.boardSize(750, 1334), '375 × 667 pt · iOS 2x · 原图 750 × 1334 px');
  assert.equal(ios.length(15), '7.5 pt');
  const android = designMeasurements(readDesignScale({ platform: 'android', factor: 1.5 }));
  assert.equal(android.size(12, 24), '8 × 16 dp');
  assert.equal(android.font(24), '16 sp（默认字号）');
  assert.equal(designMeasurements({ platform: 'web', factor: 2 }).length(9), '4.5 CSS px');
  assert.equal(designMeasurements().boardSize(750, 1334), '750 × 1334 px');
  assert.equal(readDesignScale(undefined), undefined);
  for (const invalid of [
    null,
    2,
    { platform: 'android', factor: 0 },
    { platform: 'ios', factor: '2' }
  ])
    assert.throws(() => readDesignScale(invalid), /设计倍率/);
});

test('仅切图的画板保留倍率，补传预览时将倍率转到画板', () => {
  const designScale = { platform: 'android', factor: 2 };
  const original = [{ kind: 'slice', key: '22', board: '10' }];
  applyBoardScales(original, [], { artboards: [{ id: '10' }], designScale });
  const items = [...structuredClone(original), { kind: 'board', key: '10' }];
  applyBoardScales(items, original, { artboards: [{ id: '10' }] });
  assert.deepEqual(original[0].designScale, designScale);
  assert.deepEqual(items[1].designScale, designScale);
  assert.equal(items[0].designScale, undefined);
});

test('插件画板上传可用零切图替换所选画板，保留图层、源像素和未选画板', async (t) => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'artboard-upload-'));
  const server = service(directory);
  await server.start();
  t.after(server.stop);
  let cookie;
  async function request(route, body, token) {
    const response = await fetch(`${server.url}/api${route}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Origin: 'null', Authorization: `Bearer ${token}` } : { cookie: cookie ?? '' })
      },
      body: JSON.stringify(body)
    });
    if (response.headers.has('set-cookie'))
      cookie = response.headers.get('set-cookie').split(';')[0];
    if (!response.ok) assert.fail(await response.text());
    return response.json();
  }
  await request('/setup', { name: 'artist', password: '123' });
  const project = await request('/projects', { name: '画板' });
  const { token } = await request('/photoshop/login', { name: 'artist', password: '123' });
  const png = await sharp({ create: { width: 12, height: 8, channels: 4, background: '#abc' } })
    .png()
    .toBuffer();
  async function upload(boards, scope, designScale, previous, manifestFields, options) {
    const files = {};
    const artboards = boards.map(([id, marked, name]) => {
      const preview = `previews/${id}.png`,
        file = `slices/${id}/icon.png`;
      files[preview] = png;
      if (marked) files[file] = png;
      const layer = { layerId: Number(id) + 100, name: '图标', x: 0, y: 0, width: 12, height: 8 };
      return {
        id,
        name: name ?? `画板 ${id}`,
        width: 12,
        height: 8,
        preview,
        layers: [layer],
        slices: marked ? [{ ...layer, mode: 'frame', marked: true, file }] : []
      };
    });
    files['manifest.json'] = strToU8(
      JSON.stringify({
        kind: 'gameui-photoshop-delivery',
        schemaVersion: 2,
        document: '板.psd',
        documentId: 'artboards-fixture',
        coordinateSpace: 'document-pixels-to-artboard',
        scope,
        designScale,
        artboards,
        ...manifestFields
      })
    );
    const ticket = await request(
      `/projects/${project.id}/import/jobs`,
      {
        format: 'plugin',
        note: '更新画板',
        ...(previous && { base: previous.id, doc: previous.doc }),
        ...options
      },
      token
    );
    const response = await fetch(`${server.url}/transfer/${ticket.id}/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', 'X-Upload-Ticket': ticket.token },
      body: zipSync(files)
    });
    assert.equal(response.status, 202, await response.text());
    for (let attempt = 0; attempt < 200; attempt++) {
      const job = (await request('/import-jobs')).find((j) => j.id === ticket.id);
      if (job.phase === 'error') throw Error(job.error);
      if (job.phase === 'done') return job.result;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail('等待画板投递任务超时');
  }
  const web = { platform: 'web', factor: 1 },
    ios = { platform: 'ios', factor: 2 };
  const original = await upload(
    [
      ['10', true],
      ['11', true]
    ],
    'full',
    web
  );
  await request(`/releases/${original.id}/confirm`, {});
  const first = await request(`/releases/${original.id}`);
  const update = await upload([['10', false]], 'selected', ios, original);
  await t.test('插件能读取自己的投递结果，网站上传任务仅在网页中可见', async () => {
    const ticket = await request(`/projects/${project.id}/import/jobs`, { format: 'image' });
    const form = new FormData();
    form.set('note', '缺少源图');
    const failed = await fetch(`${server.url}/transfer/${ticket.id}/upload`, {
      method: 'POST',
      headers: { 'X-Upload-Ticket': ticket.token },
      body: form
    });
    assert.equal(failed.status, 400);
    assert.ok((await request('/import-jobs')).some((j) => j.id === ticket.id));
    const pluginJobs = await request('/import-jobs', undefined, token);
    assert.ok(pluginJobs.some((j) => j.phase === 'done' && j.result.id === update.id));
    assert.ok(!pluginJobs.some((j) => j.id === ticket.id));
    const invite = await request(`/projects/${project.id}/invites`, { role: 'designer' });
    const member = { name: 'another-artist', password: '456' };
    const joined = await fetch(`${server.url}/api/invites/${invite.token}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(member)
    });
    assert.equal(joined.status, 200);
    const other = await request('/photoshop/login', member);
    assert.deepEqual(await request('/import-jobs', undefined, other.token), []);
  });
  const row = await request(`/releases/${update.id}`);
  const board = (release, key) =>
    release.items.find((item) => item.kind === 'board' && item.key === key);
  const slice = (release, key) =>
    release.items.find((item) => item.kind === 'slice' && item.board === key);
  assert.equal(slice(row, '10'), undefined);
  assert.equal(slice(first, '10').marked, true);
  assert.deepEqual(slice(row, '11'), slice(first, '11'));
  assert.deepEqual(board(row, '11'), board(first, '11'));
  const changed = board(row, '10');
  assert.deepEqual(changed.designScale, ios);
  assert.equal(changed.inspectMarkedOnly, true);
  assert.equal(changed.width, 12);
  assert.equal(changed.layers[0].width, 12);
  assert.equal(changed.layers[0].sliceKey, undefined);
  assert.equal(changed.version, board(first, '10').version);
  const image = await fetch(`${server.url}/api/releases/${row.id}/assets/${changed.id}/file`, {
    headers: { cookie }
  });
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.deepEqual(board(await request(`/releases/${original.id}`), '10').designScale, web);
  await request(`/releases/${row.id}/confirm`, {});
  await t.test('直投拒绝缺少文档标识、未知范围及非插件协议的清单', async () => {
    const boards = [['10', false]];
    await assert.rejects(
      upload(boards, 'selected', ios, update, { documentId: undefined }),
      /文档标识/
    );
    await assert.rejects(upload(boards, 'unknown', ios, update), /投递范围无效/);
    await assert.rejects(
      upload(boards, 'selected', ios, update, { schemaVersion: 1 }),
      /需要 Photoshop 插件导出的交付包/
    );
  });
  const legacy = await upload([['10', true]], 'layers', undefined, update);
  assert.deepEqual(board(await request(`/releases/${legacy.id}`), '10').designScale, ios);

  await t.test('PS 来源标识区分同名画板，改名沿用资产、评论和文件夹并记录每次交付', async (t) => {
    const base = `/projects/${project.id}`;
    const groupId = (await request(base + '/groups', { name: '同名画板' })).id;
    const sourceId = 'psd-origin-1';
    const lookup = async (layerKey, name, source = sourceId) =>
      (
        await request(
          base + '/photoshop/targets',
          { groupId, sourceId: source, boards: [{ layerKey, name }] },
          token
        )
      )[0];
    async function deliver(layerKey, name, source = sourceId) {
      const { choices } = await lookup(layerKey, name, source);
      assert.ok(choices.length <= 1);
      const target = choices[0];
      const head = target?.head && (await request(`/releases/${target.head}`));
      return upload(
        [[layerKey, false, name]],
        'selected',
        web,
        head,
        { documentId: source },
        {
          groupId,
          documentName: name,
          sourceId: source,
          layerKey,
          targetBoard: target?.asset,
          newBoard: !target,
          revision: head?.revision,
          ...(head && !head.confirmed && { editDraft: '1' })
        }
      );
    }
    // Native packages uploaded by an older plugin carry the source IDs already.
    const first = await upload(
      [['41', false, 'S']],
      'selected',
      web,
      null,
      { documentId: sourceId },
      { groupId, documentName: 'S' }
    );
    const asset = (await lookup('41', 'A')).choices[0].asset;
    const other = await deliver('42', 'A');
    const comment = await request(`/releases/${first.id}/comments`, {
      board: asset,
      x: 1,
      y: 1,
      body: '旧名称的标注'
    });
    const second = await deliver('41', 'A');
    assert.equal(second.doc, first.doc);
    assert.equal(second.number, 2);
    assert.notEqual(other.doc, second.doc);
    const history = async (r) => request(`/releases/${r.id}`);
    assert.equal(board(await history(first), '41').name, 'S');
    assert.equal(board(await history(second), '41').id, asset);
    assert.equal((await history(second)).boardRename, '画板改名：S → A');
    assert.equal((await request(`/releases/${first.id}/comments`))[0].id, comment.id);
    assert.equal((await deliver('41', 'A')).duplicate, true);
    assert.equal((await request(base + '/recent-folder')).uploads[0], asset);
    await request(`/releases/${second.id}/confirm`, { note: '审核通过' });
    assert.equal((await history(second)).boardRename, '画板改名：S → A');
    const third = await deliver('41', 'B');
    const fourth = await deliver('41', 'A');
    assert.deepEqual([third.number, fourth.number], [3, 4]);
    assert.equal((await history(fourth)).boardRename, '画板改名：B → A');
    const copy = await deliver('41', 'A', 'other-psd');
    assert.notEqual(copy.doc, first.doc);
    const files = await request(base + '/documents?canvas=1');
    for (const r of [fourth, other, copy]) {
      const file = files.find((doc) => doc.id === r.doc);
      assert.equal(file.name, 'A');
      assert.deepEqual(file.boards[0].groupIds, [groupId]);
    }
    await assert.rejects(
      request(
        base + '/import/jobs',
        {
          format: 'plugin',
          documentName: 'A',
          groupId,
          sourceId,
          layerKey: '41',
          doc: other.doc,
          targetBoard: (await lookup('42', 'A')).choices[0].asset
        },
        token
      ),
      /关联已变化/
    );
    await assert.rejects(
      upload(
        [['43', false, 'A']],
        'selected',
        web,
        null,
        { documentId: 'wrong-psd' },
        { groupId, sourceId, layerKey: '43', newBoard: true, documentName: 'A' }
      ),
      /与所选 PSD/
    );
    const race = await Promise.allSettled([deliver('44', '新板'), deliver('44', '新板')]);
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal((await lookup('44', '新板')).choices.length, 1);

    await t.test('最新网页交付缺少来源时从历史原生包找回画板', async () => {
      const native = await upload(
        [['70', false, '原名']],
        'selected',
        web,
        null,
        { documentId: 'archive-history' },
        { groupId, documentName: '原名' }
      );
      await request(`/releases/${native.id}/confirm`, {});
      const data = new FormData();
      data.set('doc', String(native.doc));
      data.set('base', String(native.id));
      const manifest = {
        kind: 'gameui-photoshop-delivery',
        schemaVersion: 1,
        document: '板.psd',
        scope: 'selected',
        artboards: [{ id: '70', name: '原名', width: 12, height: 8, preview: 'p.png', slices: [] }]
      };
      data.set(
        'archive',
        new Blob([zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'p.png': png })]),
        'legacy.zip'
      );
      const saved = await fetch(`${server.url}/api${base}/import`, {
        method: 'POST',
        headers: { cookie },
        body: data
      });
      assert.equal(saved.status, 200, await saved.text());
      const match = await lookup('70', '新名', 'archive-history');
      assert.equal(match.exact, true);
      assert.deepEqual(
        match.choices.map((b) => b.doc),
        [native.doc]
      );
      assert.deepEqual((await lookup('70', '原名', 'different-source')).choices, []);
      assert.equal((await deliver('70', '新名', 'archive-history')).doc, native.doc);
    });

    await t.test('完整清单复核与确认只移除原来叫 S 的 A', async () => {
      const endpoint = base + '/photoshop/removals';
      const inventory = { groupId, sourceId, layerKeys: ['44', '42'], completeInventory: true };
      const visible = async () =>
        (await request(base + '/documents?canvas=1')).flatMap((f) => f.boards.map((b) => b.id));
      const submit = (changes = {}) => request(endpoint, { ...inventory, ...changes }, token);
      const otherAsset = (await lookup('42', 'A')).choices[0].asset;
      const copyAsset = (await lookup('41', 'A', 'other-psd')).choices[0].asset;
      await assert.rejects(submit({ completeInventory: false }), /完整画板清单/);
      const otherUser = await request('/photoshop/login', {
        name: 'another-artist',
        password: '456'
      });
      await assert.rejects(request(endpoint, inventory, otherUser.token), /自己创建的分组/);
      const otherGroup = (await request(base + '/groups', { name: '独立的上传目录' })).id;
      assert.deepEqual((await submit({ groupId: otherGroup })).boards, []);
      const preview = await submit();
      assert.deepEqual(
        preview.boards.map((b) => [b.asset, b.layerKey, b.names]),
        [[asset, '41', ['S', 'A', 'B', 'A']]]
      );
      assert.match(preview.boards[0].thumbnail, /^data:image\/png;base64,iVBOR/);
      assert.deepEqual(
        (await submit({ sourceId: 'other-psd', layerKeys: [] })).boards.map((b) => b.asset),
        [copyAsset]
      );
      const before = await visible();
      assert.ok([asset, otherAsset, copyAsset].every((id) => before.includes(id)));
      await assert.rejects(submit({ token: preview.token, ids: [otherAsset] }), /本次核对/);
      await assert.rejects(
        submit({ token: preview.token, ids: [asset], layerKeys: ['42'] }),
        /已变化/
      );
      const rename = await fetch(`${server.url}/api${base}/canvas-boards`, {
        method: 'PUT',
        headers: { cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rename', ids: [asset], name: 'A（待复核）' })
      });
      assert.equal(rename.status, 200);
      await assert.rejects(submit({ token: preview.token, ids: [asset] }), /已变化/);
      const current = await submit();
      assert.equal((await submit({ token: current.token, ids: [asset] })).updated, 1);
      assert.deepEqual(
        await visible(),
        before.filter((id) => id !== asset)
      );
      assert.deepEqual((await submit()).boards, []);
      assert.equal((await request(`/releases/${first.id}/comments`))[0].id, comment.id);
      await assert.rejects(submit({ token: current.token, ids: [asset] }), /已变化/);
    });
  });

  await t.test('从相同源稿补录历史侧栏，版本比较和复用相同预览的其他图层快照各自独立', async () => {
    const archive = first.items.find((item) => item.kind === 'archive');
    const response = await fetch(
      `${server.url}/api/releases/${first.id}/assets/${archive.id}/file`,
      { headers: { cookie } }
    );
    assert.equal(response.status, 200);
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const manifest = JSON.parse(strFromU8(files['manifest.json']));
    for (const b of manifest.artboards) b.layers[0].opacity = 0.75;
    files['manifest.json'] = strToU8(JSON.stringify(manifest));
    const file = path.join(directory, 'styles.zip');
    const pairs = [[first.id, file]];
    await fs.writeFile(file, zipSync(files));
    assert.deepEqual(await restoreInspection(directory, pairs), [
      { release: first.id, boards: 2, layers: 2 }
    ]);
    assert.equal((await request(`/releases/${first.id}`)).inspectionStyles, undefined);

    const preview = manifest.artboards[1].preview;
    const originalPng = files[preview];
    files[preview] = await sharp(png).negate({ alpha: false }).png().toBuffer();
    await fs.writeFile(file, zipSync(files));
    await assert.rejects(restoreInspection(directory, pairs, true), /源稿与历史交付不符/);
    assert.equal((await request(`/releases/${first.id}`)).inspectionStyles, undefined);

    files[preview] = originalPng;
    await fs.writeFile(file, zipSync(files));
    await restoreInspection(directory, pairs, true);
    await restoreInspection(directory, pairs, true);
    const checked = await request(`/releases/${first.id}`);
    assert.deepEqual(checked.items, first.items);
    assert.deepEqual(checked.summary, first.summary);
    assert.equal(checked.inspectionStyles[board(first, '10').id][110].opacity, 0.75);
    const updated = await request(`/releases/${row.id}`);
    assert.equal(updated.inspectionStyles[changed.id], undefined);
    assert.equal(updated.inspectionStyles[board(row, '11').id][111].opacity, 0.75);
  });
});
