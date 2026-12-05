import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import { writePsdBuffer } from 'ag-psd';
import { checkSourcePath } from './source-path.js';
import { zipSync, unzipSync, strFromU8 } from 'fflate';

export async function checkCorrections({
  request,
  data,
  files,
  bytes,
  pid,
  unrelated,
  endpoint,
  rasterRow,
  board,
  firstRow
}) {
  const owner = (route, data, status, raw, method) =>
    request('admin', route, data, status, raw, method);
  const dev = (route, data, status, raw) => request('developer', route, data, status, raw);
  const artist = (route, data, status, raw) => request('designer', route, data, status, raw);
  const root = `/projects/${pid}`,
    directory = root + '/members';
  const { members } = await owner(directory),
    person = members.find((m) => m.role === 'developer');
  const account = directory + '/' + person.id;
  await request('designer', directory, undefined, 403);
  await request('designer', account, { role: 'viewer' }, 403, false, 'PATCH');
  await owner(account, { role: 'viewer' }, 200, false, 'PATCH');
  await dev(`/releases/${firstRow.id}/slices.zip`, undefined, 403);
  await owner(account, { role: 'developer' }, 200, false, 'PATCH');
  await dev(`/releases/${firstRow.id}/slices.zip`, undefined, 200, true);
  await owner(directory + '/' + members.find((m) => m.admin).id, undefined, 403, false, 'DELETE');
  const pending = await owner(root + '/invites', { role: 'designer' }, 201);
  await dev('/invites/' + pending.token + '/accept', {}, 409);
  const invitation = (await owner(directory)).invites[0];
  await owner(`/projects/${unrelated}/invites/${invitation.id}`, undefined, 404, false, 'DELETE');
  await owner(`${root}/invites/${invitation.id}`, undefined, 200, false, 'DELETE');
  await request('anon', '/invites/' + pending.token, undefined, 404);
  const invited = await owner(`/projects/${unrelated}/invites`, { role: 'viewer' }, 201);
  assert.equal((await dev('/invites/' + invited.token + '/accept', {})).project, unrelated);
  await owner(account, undefined, 200, false, 'DELETE');
  await dev(`/releases/${firstRow.id}`, undefined, 403);
  assert.deepEqual(
    (await dev('/projects')).map((p) => p.id),
    [unrelated]
  );
  const restored = await owner(root + '/invites', { role: 'developer' }, 201);
  await dev('/invites/' + restored.token + '/accept', {});
  const img = rasterRow.items.find((i) => i.kind === 'board'),
    source = rasterRow.items.find((i) => i.kind === 'source');
  const boardRoute = (rid, id = img.id) => `/releases/${rid}/boards/${id}`;
  const webp = await sharp(bytes).webp().toBuffer(),
    jpeg = await sharp(bytes).jpeg().toBuffer();
  const pack = () => {
    const f = new FormData();
    f.set('name', '控件');
    f.set(
      'file',
      new Blob([zipSync({ 'a/图标.png': bytes, 'b/button.webp': webp })]),
      '普通切图.zip'
    );
    return f;
  };
  await dev(boardRoute(rasterRow.id) + '/packs', pack(), 403);
  const packed = await artist(boardRoute(rasterRow.id) + '/packs', pack());
  const pr = await artist('/releases/' + packed.id),
    pkg = pr.items.find((i) => i.kind === 'board').packs[0];
  const route = boardRoute(packed.id) + '/packs/' + pkg.id;
  await dev(route, undefined, 403);
  await artist(boardRoute(rasterRow.id) + '/packs', pack(), 409);
  await artist(`/releases/${packed.id}/confirm`, {});
  assert.equal((await artist(boardRoute(packed.id) + '/packs', pack())).id, packed.id);
  await dev(boardRoute(rasterRow.id) + '/packs/' + pkg.id, undefined, 404);
  await request('viewer', route + '/download', undefined, 403);
  const entries = await dev(route),
    chosen = entries.find((f) => f.name.endsWith('webp'));
  const single = unzipSync(await dev(route + '/download?ids=' + chosen.id, undefined, 200, true));
  assert.deepEqual(Object.keys(single), [chosen.name]);
  assert.deepEqual(Buffer.from(single[chosen.name]), webp);
  assert.deepEqual(await dev(route + '/files/' + chosen.id, undefined, 200, true), webp);
  await request('viewer', route + '/files/' + chosen.id, undefined, 403);
  assert.equal(
    Object.keys(unzipSync(await dev(route + '/download', undefined, 200, true))).length,
    2
  );
  await dev(route + '/download?ids=999', undefined, 400);
  for (const [role, rid, b] of [
    ['designer', firstRow.id, board],
    ['developer', firstRow.id, board],
    ['developer', packed.id, img]
  ]) {
    const zip = unzipSync(
      await request(role, boardRoute(rid, b.id) + '/unity.zip', undefined, 200, true)
    );
    const manifest = JSON.parse(strFromU8(zip['manifest.json']));
    assert.deepEqual(manifest.canvas, { width: b.width, height: b.height });
    assert.equal(!!zip['design.png'], role === 'designer');
    assert.ok(zip[manifest.design]);
    assert.equal(new Set(manifest.elements.map((e) => e.id)).size, manifest.elements.length);
    for (const e of manifest.elements) {
      assert.deepEqual(e.rectTransform.pivot, { x: 0, y: 1 });
      assert.equal(e.rectTransform.anchoredPosition.y, 0 - e.y);
      assert.ok(zip[e.sprite]);
    }
    if (rid === packed.id) {
      assert.equal(manifest.assets.length, 2);
      assert.deepEqual(
        Buffer.from(zip[manifest.assets.find((a) => a.name.endsWith('webp')).path]),
        webp
      );
    } else {
      const slice = firstRow.items.find((i) => i.kind === 'slice' && i.board === b.key);
      assert.deepEqual(
        Buffer.from(
          zip[
            manifest.elements.find((e) => e.id === slice.id && e.spriteKind === 'independent')
              .sprite
          ]
        ),
        await dev(`/releases/${rid}/assets/${slice.id}/file`, undefined, 200, true)
      );
    }
  }
  await request('viewer', boardRoute(packed.id) + '/unity.zip', undefined, 403);
  const replace = new FormData();
  replace.set('base', packed.id);
  replace.set('note', '源图改为 JPEG');
  replace.set('path', '图标/导航.png');
  replace.set('name', '导航.png');
  replace.set('file', new Blob([jpeg]), '新图.jpg');
  const next = await artist(`/documents/${pr.doc}/assets/${source.id}`, replace),
    newRow = await artist('/releases/' + next.id),
    newSource = newRow.items.find((i) => i.kind === 'source');
  assert.equal(newSource.path, '图标/导航.jpg');
  assert.equal(newSource.name, '导航.jpg');
  const downloaded = await artist(
    `/releases/${next.id}/assets/${source.id}/file`,
    undefined,
    200,
    'response'
  );
  assert.match(downloaded.headers.get('content-disposition'), /\.jpg/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), jpeg);
  const oldFile = await artist(
    `/releases/${packed.id}/assets/${source.id}/file`,
    undefined,
    200,
    'response'
  );
  assert.match(oldFile.headers.get('content-disposition'), /\.png/);
  assert.deepEqual(Buffer.from(await oldFile.arrayBuffer()), bytes);
  await artist(`/releases/${next.id}/confirm`, {});
  const unchanged = new FormData();
  unchanged.set('base', packed.id);
  unchanged.set('head', next.id);
  unchanged.set('note', '核对原版源稿');
  unchanged.set('file', new Blob([bytes]), '原稿.png');
  const same = await artist(`/documents/${pr.doc}/assets/${source.id}`, unchanged);
  assert.equal(same.id, packed.id);
  assert.equal(same.duplicate, true);
  const newBoard = new FormData();
  newBoard.set('base', next.id);
  newBoard.set('note', '更换画板');
  newBoard.set('file', new Blob([await sharp(bytes).negate().png().toBuffer()]), '画板.png');
  const changed = await artist(`/documents/${pr.doc}/assets/${img.id}`, newBoard);
  await artist(boardRoute(changed.id) + '/packs/' + pkg.id, undefined, 404);
  const imageData = { width: 4, height: 3, data: new Uint8ClampedArray(48).fill(255) };
  const cases = [
    ['样本.psb', writePsdBuffer({ width: 4, height: 3, imageData }, { psb: true })],
    ['设计.webp', webp],
    ['设计.jpeg', jpeg]
  ];
  if (files.source) cases.push(['雾岭勘探.psd', fs.readFileSync(files.source)]);
  for (const [name, input] of cases) {
    const f = new FormData();
    f.set('format', 'image');
    f.set('source', new Blob([input]), name);
    f.set('note', '导入独立设计稿');
    const uploaded = await artist(endpoint, f);
    const row = await artist('/releases/' + uploaded.id),
      b = row.items.find((i) => i.kind === 'board');
    assert.ok(b.width > 0 && b.height > 0);
    if (name === '雾岭勘探.psd') assert.ok(b.layers.length > 0);
    await artist(`/releases/${uploaded.id}/confirm`, {});
    await checkSourcePath({ artist, root, row, bytes: input, data, name });
    assert.deepEqual(
      await artist(
        `/releases/${uploaded.id}/assets/${row.items.find((i) => i.kind === 'source').id}/file`,
        undefined,
        200,
        true
      ),
      input
    );
  }
}
