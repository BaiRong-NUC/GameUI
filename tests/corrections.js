import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { writePsdBuffer } from 'ag-psd';
import { digest } from '../server/infra/storage.js';
import { deliveryDigest } from '../server/imports/parse-cache.js';
import { legacyPack } from './legacy-pack.js';
import { checkSourcePath } from './source-path.js';
import { unzipSync, strFromU8 } from 'fflate';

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
  await dev(`/releases/${firstRow.id}/boards/${board.id}/unity.zip`, undefined, 403);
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
  await artist(boardRoute(rasterRow.id) + '/packs', {}, 404);
  const packed = await legacyPack(data, rasterRow.id, {
    'a/图标.png': bytes,
    'b/button.webp': webp
  });
  const pr = await artist('/releases/' + packed.id),
    pkg = pr.items.find((i) => i.kind === 'board').packs[0];
  const route = boardRoute(packed.id) + '/packs/' + pkg.id;
  for (const url of [
    route,
    route + '/download',
    route + '/files/0',
    boardRoute(packed.id) + '/unity.zip'
  ])
    await dev(url, undefined, 403);
  await artist(`/releases/${packed.id}/confirm`, {});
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
    ['designer', packed.id, img],
    ['developer', firstRow.id, board],
    ['developer', packed.id, img]
  ]) {
    const zip = unzipSync(
      await request(role, boardRoute(rid, b.id) + '/unity.zip', undefined, 200, true)
    );
    const manifest = JSON.parse(strFromU8(zip['manifest.json']));
    assert.deepEqual(manifest.canvas, { width: b.width, height: b.height });
    assert.equal(manifest.releaseId, rid);
    assert.equal(manifest.design, role === 'designer' ? 'design.png' : 'preview.webp');
    assert.deepEqual(
      Buffer.from(zip[manifest.design]),
      await request(role, `/releases/${rid}/assets/${b.id}/preview`, undefined, 200, true)
    );
    if (role === 'developer') {
      assert.equal(zip['design.png'], undefined);
      await dev(`/releases/${rid}/assets/${b.id}/file`, undefined, 403);
    }
    assert.equal(new Set(manifest.elements.map((e) => e.id)).size, manifest.elements.length);
    for (const e of manifest.elements) {
      assert.deepEqual(e.rectTransform.anchorMin, { x: 0.5, y: 0.5 });
      assert.deepEqual(e.rectTransform.anchorMax, { x: 0.5, y: 0.5 });
      assert.deepEqual(e.rectTransform.pivot, { x: 0.5, y: 0.5 });
      assert.deepEqual(e.rectTransform.anchoredPosition, {
        x: e.x + (e.width - b.width) / 2,
        y: (b.height - e.height) / 2 - e.y
      });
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
  await dev(`/releases/${packed.id}/assets/${source.id}/file`, undefined, 403);
  const replacement = new FormData();
  replacement.set('base', packed.id);
  replacement.set('doc', pr.doc);
  replacement.set('format', 'image');
  replacement.set('source', new Blob([jpeg]), '导航.jpg');
  replacement.set('note', '源图改为 JPEG');
  const next = await artist(endpoint, replacement);
  for (const [id, expected] of [
    [next.id, jpeg],
    [packed.id, bytes]
  ]) {
    assert.deepEqual(
      await artist(`/releases/${id}/assets/${source.id}/file`, undefined, 200, true),
      expected
    );
  }
  await artist(boardRoute(next.id) + '/packs/' + pkg.id, undefined, 404);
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
    await checkSourcePath({ artist, row, bytes: input, data, name });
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
  // The board preview is white; the independently decoded slice must stay translucent.
  function layeredPsd(red) {
    return writePsdBuffer({
      width: 4,
      height: 3,
      imageData,
      children: [
        {
          id: 10,
          name: '图标',
          artboard: { rect: { left: 1, top: 1, right: 4, bottom: 3 } },
          children: [
            {
              id: 20,
              name: '-h-信号',
              left: 2,
              top: 1,
              imageData: {
                width: 1,
                height: 1,
                data: Uint8ClampedArray.of(red, 40, 70, 128)
              }
            },
            {
              id: 23,
              name: '-h-备用信号',
              hidden: true,
              left: 1,
              top: 1,
              imageData: { width: 1, height: 1, data: Uint8ClampedArray.of(10, 30, 40, 255) }
            },
            {
              id: 21,
              name: '工具栏',
              children: [
                {
                  id: 22,
                  name: '路线标记',
                  effects: {
                    solidFill: [
                      {
                        enabled: false,
                        opacity: 1,
                        blendMode: 'normal',
                        color: { r: 10, g: 10, b: 10 }
                      }
                    ]
                  },
                  left: 2,
                  top: 2,
                  imageData: {
                    width: 2,
                    height: 1,
                    data: Uint8ClampedArray.of(80, 90, 60, 127, 1, 2, 3, 255)
                  }
                }
              ]
            }
          ]
        }
      ]
    });
  }
  const direct = new FormData();
  direct.set('format', 'image');
  direct.set('note', '分层设计稿');
  direct.set('source', new Blob([layeredPsd(200)]), '分层.psd');
  const first = await artist(endpoint, direct);
  const original = await artist('/releases/' + first.id);
  const slice = original.items.find((i) => i.kind === 'slice');
  assert.deepEqual(
    [slice.key, slice.board, slice.x, slice.y, slice.width, slice.height],
    ['20', '10', 1, 0, 1, 1]
  );
  const download = await artist(
    `/releases/${first.id}/assets/${slice.id}/file`,
    undefined,
    200,
    'response'
  );
  assert.equal(slice.path, '10/信号_20.png');
  assert.ok(decodeURIComponent(download.headers.get('content-disposition')).endsWith('信号.png'));
  const pixels = await sharp(Buffer.from(await download.arrayBuffer()))
    .raw()
    .toBuffer();
  assert.deepEqual([...pixels], [200, 40, 70, 128]);
  const plain = original.items.find((i) => i.key === '22' && i.kind === 'slice');
  const pathFor = `/releases/${first.id}/assets/${plain.id}`;
  await artist(pathFor + '/file', undefined, 400);
  const preview = await artist(pathFor + '/preview', undefined, 200, true);
  assert.deepEqual(
    [...(await sharp(preview).ensureAlpha().raw().toBuffer())],
    [80, 90, 60, 127, 1, 2, 3, 255]
  );
  assert.deepEqual(
    Object.keys(unzipSync(await artist(`/releases/${first.id}/slices.zip`, undefined, 200, true))),
    ['10/信号.png']
  );
  await artist(`/releases/${first.id}/slices.zip?ids=${plain.id}`, undefined, 400);
  assert.equal((await artist(pathFor + '/history'))[0].downloadable, false);
  await artist(`/releases/${first.id}/confirm`, {});
  const directBoard = original.items.find((i) => i.kind === 'board');
  const unityRoute = boardRoute(first.id, directBoard.id) + '/unity.zip';
  const hidden = original.items.find((i) => i.kind === 'slice' && i.hidden && i.marked);
  await dev(`${unityRoute}?show=${hidden.id}`, undefined, 400);
  await dev(`${unityRoute}?show=${plain.id}`, undefined, 400);
  const devZip = unzipSync(await dev(unityRoute, undefined, 200, true));
  const devLayout = JSON.parse(strFromU8(devZip['manifest.json']));
  assert.deepEqual(
    devLayout.elements.map((e) => [e.name, e.spriteKind]),
    [
      ['信号', 'independent'],
      ['路线标记', 'preview-crop']
    ]
  );
  assert.equal(devLayout.compositeSprite, 'appearance.png');
  assert.deepEqual(
    Buffer.from(devZip[devLayout.compositeSprite]),
    await sharp(Buffer.from(devZip['preview.webp'])).png().toBuffer()
  );
  assert.deepEqual(
    Buffer.from(devZip[devLayout.elements[1].sprite]),
    await sharp(Buffer.from(devZip['preview.webp']))
      .extract({ left: 1, top: 1, width: 2, height: 1 })
      .png()
      .toBuffer()
  );
  const directZip = unzipSync(await artist(unityRoute, undefined, 200, true));
  const directLayout = JSON.parse(strFromU8(directZip['manifest.json']));
  assert.deepEqual(
    await sharp(Buffer.from(directZip[directLayout.compositeSprite]))
      .ensureAlpha()
      .raw()
      .toBuffer(),
    await sharp(
      await artist(`/releases/${first.id}/assets/${directBoard.id}/preview`, undefined, 200, true)
    )
      .ensureAlpha()
      .raw()
      .toBuffer()
  );
  assert.deepEqual(
    directLayout.elements.map((e) => [e.name, e.spriteKind]),
    [
      ['信号', 'independent'],
      ['路线标记', 'independent']
    ]
  );
  const icon = directLayout.elements[1];
  assert.deepEqual([icon.x, icon.y, icon.width, icon.height], [1, 1, 2, 1]);
  assert.deepEqual(
    [...(await sharp(Buffer.from(directZip[icon.sprite])).raw().toBuffer())],
    [80, 90, 60, 127, 1, 2, 3, 255]
  );
  direct.set('base', first.id);
  direct.set('doc', first.doc);
  direct.set('source', new Blob([layeredPsd(90)]), '分层.psd');
  const nextPsd = await artist(endpoint, direct);
  assert.equal(nextPsd.number, 2);
  assert.deepEqual(nextPsd.summary.changed.map((i) => i.kind).sort(), ['slice', 'source']);
  direct.set('editDraft', '1');
  direct.set('base', nextPsd.id);
  direct.set('source', new Blob([layeredPsd(75)]), '分层.psd');
  const edited = await artist(endpoint, direct);
  assert.equal(edited.id, nextPsd.id);

  function grayscaleRow(values) {
    return {
      width: values.length,
      height: 1,
      data: Uint8ClampedArray.from(values.flatMap((v) => [v, v, v, 255]))
    };
  }
  const masked = writePsdBuffer({
    width: 4,
    height: 3,
    imageData,
    children: [
      {
        id: 30,
        name: '-h-带蒙版的组',
        mask: { top: 1, imageData: grayscaleRow([128, 128, 128, 128]) },
        children: [
          {
            id: 31,
            name: '像素层',
            top: 1,
            imageData: grayscaleRow([200, 200, 200, 200]),
            mask: { left: 1, top: 1, defaultColor: 255, imageData: grayscaleRow([0, 128, 255]) }
          }
        ]
      }
    ]
  });
  const maskedUpload = new FormData();
  maskedUpload.set('format', 'image');
  maskedUpload.set('source', new Blob([masked]), '蒙版.psd');
  maskedUpload.set('note', '像素和组蒙版');
  const maskedRelease = await artist(endpoint, maskedUpload);
  const maskedRow = await artist(`/releases/${maskedRelease.id}`);
  const maskedSlice = maskedRow.items.find((item) => item.kind === 'slice');
  const png = await artist(
    `/releases/${maskedRelease.id}/assets/${maskedSlice.id}/file`,
    undefined,
    200,
    true
  );
  const alpha = await sharp(png).extractChannel('alpha').raw().toBuffer();
  assert.equal(maskedSlice.key, '30');
  assert.deepEqual([...alpha], [128, 0, 64, 128]);

  // Simulate re-importing identical PSD bytes after a renderer upgrade. An
  // older release keeps its original thumbnail, even when source hashes match.
  await artist(`/releases/${maskedRelease.id}/confirm`, {});
  const sourceItem = maskedRow.items.find((i) => i.kind === 'source');
  const previewUrl = (id) => `/releases/${id}/assets/${sourceItem.id}/preview`;
  const clean = await artist(previewUrl(maskedRelease.id), undefined, 200, true);
  const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
  try {
    const legacy = db
      .prepare(
        'SELECT hash FROM source_previews WHERE hash<>(SELECT hash FROM source_previews WHERE version=?) LIMIT 1'
      )
      .get(sourceItem.version);
    db.prepare('UPDATE source_previews SET hash=? WHERE version=?').run(
      legacy.hash,
      sourceItem.version
    );
    const cached = db
      .prepare('SELECT * FROM standalone_parses WHERE release=?')
      .get(maskedRelease.id);
    // A pre-marker parse stored the original layer names in the inspector.
    const board = maskedRow.items.find((i) => i.kind === 'board');
    board.layers[0].name = '-h-带蒙版的组';
    db.prepare('UPDATE releases SET items=? WHERE id=?').run(
      JSON.stringify(maskedRow.items),
      maskedRelease.id
    );
    const parsed = JSON.parse(cached.parsed);
    parsed.artboards[0].layers = board.layers;
    parsed.sourcePreview = legacy.hash;
    db.prepare('UPDATE initial_imports SET digest=? WHERE release=?').run(
      deliveryDigest(parsed, cached.hash, digest),
      maskedRelease.id
    );
    db.prepare('INSERT INTO standalone_parses VALUES(?,?,?,2,?)').run(
      maskedRelease.id,
      cached.hash,
      cached.name,
      JSON.stringify(parsed)
    );
  } finally {
    db.close();
  }
  const oldPreview = await artist(previewUrl(maskedRelease.id), undefined, 200, true);
  assert.notDeepEqual(oldPreview, clean);
  maskedUpload.set('base', maskedRelease.id);
  maskedUpload.set('doc', maskedRelease.doc);
  const reparsed = await artist(endpoint, maskedUpload);
  assert.equal(reparsed.reusedParse, false);
  assert.deepEqual(await artist(previewUrl(reparsed.id), undefined, 200, true), clean);
  assert.deepEqual(await artist(previewUrl(maskedRelease.id), undefined, 200, true), oldPreview);
  maskedUpload.set('base', reparsed.id);
  maskedUpload.set('editDraft', '1');
  const cached = await artist(endpoint, maskedUpload);
  assert.equal(cached.reusedParse, true);
  assert.deepEqual(await artist(previewUrl(cached.id), undefined, 200, true), clean);
}
