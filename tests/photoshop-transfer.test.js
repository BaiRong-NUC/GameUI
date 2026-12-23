import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { zipSync, strToU8, unzipSync } from 'fflate';
import { service } from './service.js';
import { runInNewContext } from 'node:vm';
import { request as httpRequest } from 'node:http';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { receiveUpload } from '../server/imports/upload.js';
import { assetDownloadPath } from '../public/shared/delivery-slices.js';

test('仅还原与 PS 图层名和编号对应的切图路径', () => {
  const pathFor = (name, path, key = '7') =>
    assetDownloadPath({ kind: 'slice', marked: true, name, path, key });
  assert.equal(pathFor('图标_7', '10/图标_7_7.png'), '10/图标_7.png');
  assert.equal(pathFor('图标', '自定义/封面_7.png'), '自定义/封面_7.png');
  assert.equal(pathFor('图标', '10/图标_8.png'), '10/图标_8.png');
  assert.equal(pathFor('图标', '10/-h-图标_7.png'), '10/图标.png');
  assert.equal(pathFor('a/b:1', '10/a_b_1_7.png'), '10/a_b_1.png');
  assert.equal(pathFor('A.png', '10/A.png_7.png'), '10/A.png');
  assert.equal(pathFor('CON', '10/CON_7.png'), '10/_CON.png');
  const key = 'auto-' + 'a'.repeat(32);
  assert.equal(pathFor('星星', `image/星星_${key}.png`, key), 'image/星星.png');
  const long = 'a'.repeat(70);
  assert.equal(pathFor(long + '_4', `10/${long}_7.png`), `10/${long}_4.png`);
});

async function pluginModule(file, modules = {}) {
  const module = { exports: {} };
  runInNewContext(await fs.readFile(file, 'utf8'), {
    module,
    Uint8Array,
    ArrayBuffer,
    DataView,
    require: (name) => modules[name]
  });
  return module.exports;
}

function feedbackDocument() {
  const elements = new Map();
  return {
    createElement: () => ({ appendChild() {} }),
    getElementById(id) {
      if (!elements.has(id)) {
        const attributes = new Map();
        elements.set(id, {
          style: {},
          textContent: '',
          value: '',
          children: [],
          appendChild() {},
          focus() {},
          getAttribute: (key) => attributes.get(key),
          setAttribute: (key, value) => attributes.set(key, value),
          removeAttribute: (key) => attributes.delete(key),
          querySelector: () => ({}),
          querySelectorAll: () => [],
          classList: { toggle() {} },
          addEventListener() {}
        });
      }
      return elements.get(id);
    },
    querySelectorAll: () => [],
    addEventListener() {}
  };
}

test('接收文件时连续 120 秒无数据返回 408，接收完成后允许继续写盘', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const req = new PassThrough();
  const res = {
    status(code) {
      assert.equal(code, 408);
      return this;
    },
    set(key, value) {
      assert.deepEqual([key, value], ['Connection', 'close']);
      return this;
    },
    json({ error }) {
      assert.match(error, /120 秒.*重新上传/);
    }
  };
  const pending = receiveUpload(req, res, () => finished(req));
  req.write('partial');
  t.mock.timers.tick(119999);
  assert.equal(req.destroyed, false);
  t.mock.timers.tick(1);
  await assert.rejects(pending, { status: 408 });
  assert.equal(req.destroyed, true);

  const complete = new PassThrough();
  const disk = Promise.withResolvers();
  const flushing = receiveUpload(complete, res, () => disk.promise);
  complete.complete = true;
  t.mock.timers.tick(180000);
  assert.equal(complete.destroyed, false);
  disk.resolve();
  await flushing;
});

test('Photoshop 选区直接投递支持无画板文档，追加时保留未选切图', async (t) => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'ps-transfer-'));
  const server = service(directory);
  await server.start();
  t.after(server.stop);
  let cookie;
  async function api(route, data) {
    const response = await fetch(server.url + '/api' + route, {
      method: data ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) },
      body: JSON.stringify(data)
    });
    if (!response.ok) assert.fail(await response.text());
    if (response.headers.has('set-cookie'))
      cookie = response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }
  await api('/setup', { name: 'artist', password: '123' });
  const project = await api('/projects', { name: 'Photoshop' });
  async function pluginRequest(route, data, bearer, method = data ? 'POST' : 'GET') {
    return fetch(server.url + '/api' + route, {
      method,
      headers: {
        Origin: 'null',
        'Content-Type': 'application/json',
        ...(bearer && { Authorization: 'Bearer ' + bearer })
      },
      body: JSON.stringify(data)
    });
  }
  assert.equal(
    (await pluginRequest('/photoshop/login', { name: 'artist', password: 'wrong' })).status,
    401
  );
  const login = await pluginRequest('/photoshop/login', { name: 'artist', password: '123' });
  assert.equal(login.headers.get('set-cookie'), null);
  const { token } = await login.json();
  const available = await (await pluginRequest('/projects', undefined, token)).json();
  assert.ok(available.some((p) => p.id === project.id && p.permissions.includes('upload')));
  const invitation = await api(`/projects/${project.id}/invites`, { role: 'viewer' });
  const join = await pluginRequest(`/invites/${invitation.token}/accept`, {
    name: 'reader',
    password: '123'
  });
  // Registration is a website action and uses the website's origin check.
  assert.equal(join.status, 403);
  const accepted = await fetch(server.url + `/api/invites/${invitation.token}/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'reader', password: '123' })
  });
  assert.equal(accepted.status, 200);
  const viewer = await (
    await pluginRequest('/photoshop/login', { name: 'reader', password: '123' })
  ).json();
  const viewerProjects = await (await pluginRequest('/projects', undefined, viewer.token)).json();
  assert.equal(viewerProjects.filter((p) => p.permissions.includes('upload')).length, 0);
  assert.equal(
    (
      await pluginRequest(
        `/projects/${project.id}/import/jobs`,
        { format: 'plugin', note: 'read only' },
        viewer.token
      )
    ).status,
    403
  );
  assert.equal(
    (await pluginRequest('/projects', { name: 'unauthorized' }, viewer.token)).status,
    403
  );
  const another = await pluginRequest('/projects', { name: '其他项目' }, token);
  assert.equal(another.status, 201);
  const otherProject = await another.json();
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#abcdef80' } })
    .png()
    .toBuffer();
  const board = {
    id: 'image',
    name: '示例',
    preview: 'preview.png',
    width: 8,
    height: 8,
    x: 0,
    y: 0
  };
  function slice(id, name) {
    return {
      name,
      layerId: id,
      file: `${id}.png`,
      x: 0,
      y: 0,
      width: 8,
      height: 8,
      center: { x: 2, y: 3 },
      mode: 'frame'
    };
  }
  async function deliver(
    slices,
    target = {},
    scope = 'layers',
    withPreview = true,
    boardFields = {}
  ) {
    const manifest = {
      kind: 'gameui-photoshop-delivery',
      schemaVersion: 2,
      scope,
      documentId: 'sample',
      document: '示例.psd',
      coordinateSpace: 'document-pixels-to-artboard',
      artboards: [
        { ...board, ...boardFields, preview: withPreview ? board.preview : undefined, slices }
      ]
    };
    const zip = zipSync(
      {
        ...(withPreview && { 'preview.png': png }),
        ...Object.fromEntries(slices.map((s) => [s.file, png])),
        'manifest.json': strToU8(JSON.stringify(manifest))
      },
      { level: 0 }
    );
    const incremental = scope === 'full' && !!target.base;
    const ticketResponse = await pluginRequest(
      `/projects/${project.id}/import/jobs`,
      {
        format: 'plugin',
        reuseImages: incremental,
        note: '美术选区',
        ...target
      },
      token
    );
    assert.equal(ticketResponse.status, 200);
    const ticket = await ticketResponse.json();
    let wire = zip;
    if (incremental) {
      const sha256 = await pluginModule('public/vendor/sha256.js');
      const { deltaUpload } = await pluginModule('photoshop-panel/delta.js', {
        './sha256.js': sha256,
        './fflate.js': { strToU8 }
      });
      const delta = deltaUpload(zip, ticket.reuse);
      assert.ok(delta?.reused && delta.body.length < zip.length);
      wire = delta.body;
    }
    const send = () =>
      fetch(`${server.url}/transfer/${ticket.id}/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': incremental ? 'application/vnd.gameui.zip-delta' : 'application/zip',
          'X-Upload-Ticket': ticket.token
        },
        body: wire
      });
    const response = await send();
    assert.equal(response.status, 202, await response.text());
    assert.equal((await send()).status, 409);
    for (let attempt = 0; attempt < 200; attempt++) {
      const job = (await api('/import-jobs')).find((j) => j.id === ticket.id);
      assert.notEqual(job.phase, 'error', job.error);
      if (job.phase === 'done') {
        assert.equal(job.progress, 100);
        if (incremental) {
          const { items } = await api(`/releases/${job.result.id}`);
          const archive = items.find((item) => item.kind === 'archive');
          const response = await fetch(
            `${server.url}/api/releases/${job.result.id}/assets/${archive.id}/file`,
            { headers: { cookie } }
          );
          assert.deepEqual(new Uint8Array(await response.arrayBuffer()), zip);
        }
        return job.result;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail('等待直投交付超时');
  }
  await t.test('传输中途断开时作业结束并回收临时文件', async (t) => {
    const job = await api(`/projects/${project.id}/import/jobs`, { format: 'plugin' });
    const upload = httpRequest(`${server.url}/transfer/${job.id}/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', 'X-Upload-Ticket': job.token }
    });
    t.after(() => upload.destroy());
    upload.on('error', (err) => assert.equal(err.code, 'ECONNRESET'));
    upload.write(Buffer.alloc(136428));
    const spool = path.join(directory, 'import-spool');
    const status = async () => (await api('/import-jobs')).find((item) => item.id === job.id);
    for (let i = 0; i < 100 && !(await fs.readdir(spool)).length; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await status()).phase, 'uploading');
    assert.equal((await fs.readdir(spool)).length, 1);
    upload.destroy();
    for (let i = 0; i < 100 && (await fs.readdir(spool)).length; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(await fs.readdir(spool), []);
    const failed = await status();
    assert.equal(failed.phase, 'error');
    assert.match(failed.error, /上传中断.*重新上传/);
  });
  const original = await deliver([{ ...slice(10, '主页'), hidden: true }, slice(11, '播放')]);
  const firstRow = await api(`/releases/${original.id}`);
  const job = (await api('/import-jobs')).find((j) => j.result?.id === original.id);
  const updatePath = `/projects/${project.id}/design-updates`;
  const viewerInbox = async () =>
    (
      await fetch(server.url + '/api/me/design-updates', {
        headers: { cookie: accepted.headers.get('set-cookie').split(';')[0] }
      })
    ).json();
  assert.deepEqual(await viewerInbox(), []);
  assert.equal(
    (await pluginRequest(`/projects/${otherProject.id}/design-updates`, { jobs: [job.id] }, token))
      .status,
    409
  );
  assert.equal((await pluginRequest(updatePath, { jobs: [job.id] }, viewer.token)).status, 403);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await (await pluginRequest(updatePath, { jobs: [job.id] }, token)).json(), {
      recipients: 1
    });
  const inbox = await viewerInbox();
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].release, original.id);
  assert.equal(inbox[0].canView, true);
  assert.deepEqual(await api('/me/design-updates'), []);
  const hiddenItem = firstRow.items.find((i) => i.key === '10');
  assert.equal(hiddenItem.hidden, true);
  await api(`/releases/${original.id}/assets/${hiddenItem.id}/visibility`, {
    hidden: false,
    confirmed: false,
    revision: firstRow.revision
  });
  await api(`/releases/${original.id}/confirm`, {
    revision: (await api(`/releases/${original.id}`)).revision
  });
  assert.equal((await viewerInbox())[0].canView, true);
  const update = await deliver(
    [slice(11, '开始游戏'), slice(12, '设置')],
    {
      doc: original.doc,
      base: original.id,
      revision: (await api(`/releases/${original.id}`)).revision
    },
    'layers',
    false
  );
  const release = await api(`/releases/${update.id}`);
  assert.deepEqual(
    release.items.find((i) => i.kind === 'board'),
    firstRow.items.find((i) => i.kind === 'board')
  );
  const slices = release.items
    .filter((i) => i.kind === 'slice')
    .sort((a, b) => a.key.localeCompare(b.key));
  assert.deepEqual(
    slices.map((s) => s.name),
    ['主页', '开始游戏', '设置']
  );
  assert.equal(slices[0].libraryHidden, false);
  assert.equal(slices[0].hidden, true);
  assert.equal(slices[1].board, 'image');
  assert.deepEqual(slices[1].center, { x: 2, y: 3 });
  const zipUrl = `${server.url}/api/releases/${update.id}/slices.zip`;
  for (const query of ['', `?ids=${slices.map((s) => s.id).join(',')}`]) {
    const result = await fetch(zipUrl + query, { headers: { cookie } });
    assert.equal(result.status, 200);
    assert.deepEqual(
      Object.keys(unzipSync(new Uint8Array(await result.arrayBuffer()))).sort(),
      [slices[1].path, slices[2].path].sort()
    );
  }
  assert.equal((await fetch(zipUrl + '?ids=' + slices[0].id, { headers: { cookie } })).status, 404);
  await t.test('网站下载按 PS 原名取件，同名切图分目录，保留名称中的数字和倍率', async () => {
    function named(id, name) {
      return { ...slice(id, name), file: `slices/image/${name}_${id}.png`, marked: true };
    }
    const chest = 'img_event_chest_blue';
    const delivery = await deliver(
      [
        named(16856, chest),
        named(18009, chest),
        named(18017, 'treetop_img_skyclound_5'),
        named(18014, 'treetop_img_sky'),
        { ...named(18015, 'treetop_img_sky'), hidden: true },
        { ...slice(7, 'icon_7'), file: 'slices/image/icon_7.png' }
      ],
      { documentName: '树顶宝藏' },
      'layers',
      false
    );
    const route = `/releases/${delivery.id}`;
    const items = (await api(route)).items.filter((i) => i.kind === 'slice');
    const first = items.find((i) => i.key === '16856');
    const file = await fetch(`${server.url}/api${route}/assets/${first.id}/file`, {
      headers: { cookie }
    });
    assert.equal(file.headers.get('content-disposition'), `attachment; filename=${chest}.png`);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
    async function bundle(query = '', release = delivery.id) {
      const res = await fetch(`${server.url}/api/releases/${release}/slices.zip${query}`, {
        headers: { cookie }
      });
      assert.equal(res.status, 200);
      return unzipSync(new Uint8Array(await res.arrayBuffer()));
    }
    const full = await bundle();
    assert.deepEqual(Object.keys(full).sort(), [
      'image/icon_7.png',
      `image/layer-16856/${chest}.png`,
      `image/layer-18009/${chest}.png`,
      'image/treetop_img_sky.png',
      'image/treetop_img_skyclound_5.png'
    ]);
    assert.deepEqual(Object.keys(await bundle(`?ids=${first.id}`)), [`image/${chest}.png`]);
    const ios = await bundle(`?ids=${first.id}&format=png&platform=ios&scales=1,2,3`);
    assert.deepEqual(Object.keys(ios), [
      `ios/image/${chest}.png`,
      `ios/image/${chest}@2x.png`,
      `ios/image/${chest}@3x.png`
    ]);
    const android = await bundle('?format=webp&platform=android&scales=1.5');
    assert.ok(android[`drawable-hdpi/image/layer-16856/${chest}.webp`]);
    assert.ok(android[`drawable-hdpi/image/layer-18009/${chest}.webp`]);
    assert.equal(Object.keys(android).length, 5);

    const variants = await deliver(
      [
        named(11, 'icon'),
        named(12, 'Icon@2x'),
        { ...slice(13, '备用'), file: 'slices/image/layer-11/icon@2x.png' }
      ],
      { documentName: '倍率冲突' },
      'layers',
      false
    );
    const web = await bundle('?format=png&platform=web&scales=1,2', variants.id);
    assert.equal(Object.keys(web).length, 6);
    assert.ok(web['web/image/layer-11-2/icon@2x.png']);
    assert.ok(web['web/image/layer-12/Icon@2x.png']);
    assert.ok(web['web/image/layer-11/icon@2x.png']);
  });
  const layerInfo = (layerId, name, type, parentId, depth) => ({
    layerId,
    name,
    type,
    parentId,
    depth,
    x: 0,
    y: 0,
    width: 8,
    height: 8
  });
  const group = layerInfo(31, '-s-Punch', 'group', null, 0);
  const icon = layerInfo(32, '图标', 'layer', 31, 1);
  const guide = layerInfo(33, '-slice-', 'shape', 31, 1);
  const oldMarks = await deliver(
    [slice(31, group.name), slice(32, icon.name), slice(33, guide.name), slice(34, '保留')],
    { documentName: '标记兼容' },
    'full',
    true,
    { layers: [group, icon, guide] }
  );
  await api(`/releases/${oldMarks.id}/confirm`, {});
  const cleanMarks = await deliver(
    [{ ...slice(31, 'Punch'), marked: true }],
    { doc: oldMarks.doc, base: oldMarks.id },
    'layers',
    false,
    { layers: [{ ...group, name: 'Punch' }, icon], sliceGuides: [guide.layerId] }
  );
  const cleaned = (await api(`/releases/${cleanMarks.id}`)).items;
  assert.deepEqual(
    cleaned
      .filter((i) => i.kind === 'slice')
      .map((i) => i.name)
      .sort(),
    ['Punch', '保留']
  );
  assert.ok(
    !cleaned.find((i) => i.kind === 'board').layers.some((l) => l.layerId === guide.layerId)
  );
  const explicitZip = await fetch(`${server.url}/api/releases/${cleanMarks.id}/slices.zip`, {
    headers: { cookie }
  });
  assert.equal(explicitZip.status, 200);
  assert.deepEqual(
    Object.keys(unzipSync(new Uint8Array(await explicitZip.arrayBuffer()))).sort(),
    cleaned
      .filter((i) => i.kind === 'slice')
      .map((i) => i.path)
      .sort()
  );
  const groups = `/projects/${project.id}/groups`;
  const rootGroup = await (await pluginRequest(groups, { name: '界面' }, token)).json();
  const child = await (
    await pluginRequest(groups, { name: '商城', parentId: rootGroup.id }, token)
  ).json();
  const ownGroups = await (await pluginRequest(groups, undefined, token)).json();
  assert.equal(ownGroups.find((g) => g.id === child.id).path, '界面 / 商城');
  assert.deepEqual(await (await pluginRequest(groups, undefined, viewer.token)).json(), []);
  const custom = { groupId: child.id, documentName: '商城首页.psd' };
  const first = await deliver([slice(10, '主页')], custom, 'layers', false);
  const sliceOnlyItems = (await api(`/releases/${first.id}`)).items;
  assert.equal(
    sliceOnlyItems.some((i) => i.kind === 'board'),
    false
  );
  assert.equal(sliceOnlyItems.find((i) => i.kind === 'slice').boardName, '示例');
  const grouped = (await api(`/projects/${project.id}/documents`)).find((f) => f.id === first.doc);
  assert.equal(grouped.name, custom.documentName);
  assert.equal(grouped.groupId, child.id);
  const ticketPath = `/projects/${project.id}/import/jobs`;
  assert.equal(
    (await pluginRequest(ticketPath, { format: 'plugin', note: '重复新建', ...custom }, token))
      .status,
    409
  );
  await api(`/releases/${first.id}/confirm`, {});
  const next = await deliver([slice(10, '主页')], {
    groupId: child.id,
    doc: first.doc,
    base: first.id
  });
  assert.equal(next.doc, first.doc);
  assert.equal(next.number, 2);
  const revised = await deliver(
    [slice(11, '开始')],
    {
      groupId: child.id,
      doc: first.doc,
      base: next.id,
      editDraft: '1'
    },
    'full'
  );
  assert.equal(revised.id, next.id);
  const full = await api(`/releases/${revised.id}`);
  assert.deepEqual(
    full.items.filter((i) => i.kind === 'slice').map((i) => i.key),
    ['11']
  );
  assert.equal(full.items.find((i) => i.kind === 'archive').coverBoard, 'image');
  const inviteArtist = await api(`/projects/${project.id}/invites`, { role: 'designer' });
  await fetch(server.url + `/api/invites/${inviteArtist.token}/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'artist2', password: '123' })
  });
  const secondArtist = await (
    await pluginRequest('/photoshop/login', { name: 'artist2', password: '123' })
  ).json();
  const foreign = await (
    await pluginRequest(groups, { name: '其他美术' }, secondArtist.token)
  ).json();
  assert.ok(foreign.id);
  for (const method of ['PATCH', 'DELETE'])
    assert.equal(
      (await pluginRequest(`${groups}/${foreign.id}`, { name: '修改' }, token, method)).status,
      403
    );
  assert.equal(
    (await pluginRequest(`${groups}/${rootGroup.id}`, undefined, token, 'DELETE')).status,
    409
  );
  assert.equal(
    (await pluginRequest(`${groups}/${child.id}`, { name: '新商城' }, token, 'PATCH')).status,
    200
  );
  assert.equal(
    (await pluginRequest(`${groups}/${child.id}`, undefined, token, 'DELETE')).status,
    200
  );
  assert.equal(
    (await api(`/projects/${project.id}/documents`)).find((f) => f.id === first.doc).groupId,
    null
  );
  assert.equal(
    (
      await pluginRequest(
        ticketPath,
        { format: 'plugin', note: '归属校验', groupId: foreign.id },
        token
      )
    ).status,
    403
  );
  assert.equal(
    (await pluginRequest(groups, { name: '子目录', parentId: foreign.id }, token)).status,
    403
  );
  assert.equal((await pluginRequest('/logout', {}, token)).status, 200);
  assert.equal((await pluginRequest('/projects', undefined, token)).status, 401);
  assert.equal((await api('/session')).user.name, 'artist');
});

test('重开插件后仍按全尺寸像素复用，单像素变化或缓存损坏触发重绘', async () => {
  const sha256 = await pluginModule('public/vendor/sha256.js');
  const disk = new Map();
  const folder = {
    getEntries: () => [...disk.values()],
    createFile(name) {
      const file = {
        name,
        read: () => file.bytes,
        write: (data) => {
          file.bytes = data;
        },
        delete: () => disk.delete(name)
      };
      disk.set(name, file);
      return file;
    }
  };
  let sample = 2,
    renders = 0;
  const modules = {
    './sha256.js': sha256,
    uxp: {
      storage: {
        localFileSystem: { getDataFolder: () => ({ getEntry: () => folder }) },
        formats: { binary: 'binary' }
      }
    },
    photoshop: {
      app: { version: '26' },
      imaging: {
        getPixels: ({ sourceBounds }) => ({
          sourceBounds,
          imageData: {
            width: 1,
            height: 1,
            components: 4,
            getData: () => Uint8Array.of(0, 0, sample, 255),
            dispose() {}
          }
        })
      }
    }
  };
  async function exportAgain() {
    const { renderCache } = await pluginModule('photoshop-panel/render-cache.js', modules);
    const cache = await renderCache('psd');
    const image = await cache.render(
      { id: 3, resolution: 72 },
      { left: 0, top: 0 },
      { width: 1, height: 1, x: 0, y: 0 },
      { id: 9 },
      [],
      () => {
        renders++;
        return Uint8Array.of(sample);
      }
    );
    assert.deepEqual([...image], [sample]);
  }
  await exportAgain();
  await exportAgain();
  assert.equal(renders, 1);
  sample++;
  await exportAgain();
  assert.equal(renders, 2);
  new Uint8Array(disk.values().next().value.bytes)[128]++;
  await exportAgain();
  assert.equal(renders, 3);
});

test('插件自动识别画板和多选组，合成依赖、保留隐藏素材并跳过空图层', async () => {
  const { runInNewContext } = await import('node:vm');
  const { unzipSync, strFromU8 } = await import('fflate');
  const zip = unzipSync(await fs.readFile('public/photoshop/GameUI-Delivery.ccx'));
  const mod = { exports: {} };
  runInNewContext(strFromU8(zip['selection.js']), { module: mod });
  const { planSlices, groupComposite } = mod.exports;
  function node(id, children = null, options = {}) {
    return {
      item: { layerId: id, type: children ? 'group' : 'layer', width: 8, height: 8 },
      children,
      ...options
    };
  }
  const mask = node(5, [node(6)], { composite: true });
  const clip = node(7, null, { clipped: true });
  const group = node(1, [node(2), node(3), mask, clip, node(8)]);
  const hidden = node(9, [node(10)]);
  hidden.item.hidden = true;
  const empty = node(11);
  empty.item.width = 0;
  const adj = node(12);
  adj.item.type = 'adjustment';
  function check(ids, expected, board = false) {
    const slices = planSlices([group, hidden, empty, adj, node(13)], new Set(ids), board);
    assert.deepEqual(
      Array.from(slices, (n) => n.item.layerId),
      expected
    );
    return slices;
  }
  check([], [2, 3, 5, 8, 10, 13], true);
  check([1, 2, 5, 6], [2, 3, 5, 8]);
  check([6], [5]);
  assert.equal(check([7], [8])[0].overlays[0], clip);
  check([9, 10, 11, 12], [10]);
  assert.equal(
    groupComposite({ name: '标题' }, { layerEffects: { shadow: { enabled: false } } }, []),
    false
  );
  assert.equal(
    groupComposite({ name: '标题' }, { layerEffects: { shadows: [{ enabled: true }] } }, []),
    true
  );
  assert.equal(groupComposite({ name: '标题' }, { hasUserMask: true }, []), true);
  assert.equal(groupComposite({ name: '-s-icon' }, {}, []), true);
  assert.equal(groupComposite({ name: '调色' }, {}, [adj]), true);
});

test('PS 多选时只复制当前切图，临时画布按实际复制的图层定位', async () => {
  const { runInNewContext } = await import('node:vm');
  const bounds = { left: 0, top: 0, right: 16, bottom: 16 };
  const target = { id: 7, bounds };
  const source = { activeLayers: [target, { id: 8 }] };
  const temp = {
    layers: [{ id: 1 }],
    saveAs: { png: async () => {} },
    closeWithoutSaving: async () => {}
  };
  const app = { activeDocument: source, createDocument: async () => temp };
  const action = {
    batchPlay: async (commands) => {
      assert.equal(commands.length, 1);
      assert.equal(commands[0]._obj, 'select');
      assert.equal(commands[0]._target[0]._id, target.id);
      source.activeLayers = [target];
      return [{}];
    }
  };
  source.duplicateLayers = async () => {
    assert.deepEqual(source.activeLayers, [target]);
    temp.layers.unshift({ id: 2, bounds });
    return []; // Selection returned by the host need not describe the new document.
  };
  const context = {
    require: (name) =>
      ({ photoshop: { app, action }, uxp: { storage: { formats: {} } } })[name] || {},
    document: { getElementById: () => ({}) }
  };
  runInNewContext(await fs.readFile('photoshop-panel/panel.js', 'utf8'), context);
  const entry = { x: 0, y: 0, width: 16, height: 16 };
  const result = await context.png(source, bounds, entry, target, { read: async () => [42] });
  assert.deepEqual(Array.from(result), [42]);
  assert.equal(app.activeDocument, source);
});

test('PS 2023 缺少像素接口时只裁剪合并副本，导出异常也关闭临时文档', async () => {
  const pkg = unzipSync(await fs.readFile('public/photoshop/GameUI-Delivery.ccx'));
  assert.equal(JSON.parse(Buffer.from(pkg['manifest.json'])).host.minVersion, '24.0.0');
  const area = { left: 120, top: 10, right: 152, bottom: 34 };
  const entry = { width: 32, height: 24 };
  const calls = [];
  const temp = {
    ...entry,
    saveAs: { png: () => calls.push('save') },
    closeWithoutSaving: () => calls.push('close canvas')
  };
  const merged = {
    id: 2,
    width: 200,
    height: 100,
    layers: [{ id: 3 }],
    crop(bounds) {
      assert.equal(bounds, area);
      calls.push('crop');
    },
    duplicateLayers(layers, target) {
      assert.equal(layers[0], merged.layers[0]);
      assert.equal(target, temp);
      calls.push('copy');
    },
    closeWithoutSaving: () => calls.push('close merged')
  };
  const doc = {
    id: 1,
    duplicate(name, mergeLayersOnly) {
      assert.equal(app.activeDocument, doc);
      assert.equal(mergeLayersOnly, true);
      return (app.activeDocument = merged);
    }
  };
  const app = { activeDocument: doc, createDocument: () => (app.activeDocument = temp) };
  const modules = { photoshop: { app }, uxp: { storage: { formats: {} } } };
  const context = { require: (name) => modules[name] || {} };
  runInNewContext(Buffer.from(pkg['panel.js']).toString(), context);
  const render = () => context.png(doc, area, entry, null, { read: () => [42] });
  assert.deepEqual(Array.from(await render()), [42]);
  assert.deepEqual(calls, ['crop', 'copy', 'close merged', 'save', 'close canvas']);
  assert.equal(app.activeDocument, doc);
  calls.length = 0;
  merged.crop = () => {
    throw Error('裁剪失败');
  };
  await assert.rejects(render(), /裁剪失败/);
  assert.deepEqual(calls, ['close merged', 'close canvas']);
  assert.equal(app.activeDocument, doc);
});

test('按标记上传使用直属矢量框的尺寸，预览排除辅助层，空画板仍可更新', async () => {
  const owner = { id: 40, name: '切图', visible: true };
  const group = { id: 41, name: '-s-game_icon', parent: owner, visible: true };
  const guide = { id: 42, name: '-slice-', parent: group, visible: true };
  group.layers = [guide, { id: 43, name: '图标', parent: group, visible: true }];
  owner.layers = [
    group,
    { id: 44, name: '-h-按钮', parent: owner, visible: true },
    { id: 45, name: '-slice-', parent: owner, visible: true }
  ];
  const doc = { id: 100, name: '样例.psd', artboards: [owner], layers: [owner], activeLayers: [] };
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom });
  const bounds = rect(100, 200, 900, 800);
  const modules = {
    photoshop: { app: { activeDocument: doc } },
    uxp: { storage: {} },
    './fflate.js': { zipSync, strToU8 },
    './selection.js': await pluginModule('photoshop-panel/selection.js')
  };
  const context = {
    module: {},
    require: (key) => modules[key],
    document: feedbackDocument()
  };
  runInNewContext(await fs.readFile('photoshop-panel/panel.js', 'utf8'), context);
  context.descriptor = async (ref, prop) => {
    if (prop === 'XMPMetadataAsUTF8') return { XMPMetadataAsUTF8: 'xmpMM:DocumentID="marked"' };
    if (prop === 'artboard') return { artboard: { artboardRect: bounds } };
    return { bounds, boundsNoEffects: ref._id === guide.id ? rect(150, 250, 632, 732) : bounds };
  };
  const host = {
    suspendHistory: async () => 5,
    resumeHistory: async (id, commit) => {
      assert.equal(id, 5);
      assert.equal(commit, false);
      guide.visible = true;
    }
  };
  context.png = async () => {
    assert.equal(guide.visible, false);
    return Uint8Array.of(1);
  };
  const options = { markedOnly: true, designScale: { platform: 'ios', factor: 2 } };
  const exportBoard = () =>
    context.exportSelection(doc, [owner], 'selected', {}, { hostControl: host }, options);
  const files = unzipSync((await exportBoard()).bytes);
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
  const [board] = manifest.artboards;
  assert.deepEqual(manifest.designScale, options.designScale);
  assert.ok(files[board.preview]);
  assert.equal(board.inspectMarkedOnly, true);
  assert.deepEqual(
    board.slices.map((s) => [s.name, s.mode, s.x, s.y, s.width, s.height]),
    [
      ['game_icon', 'frame', 50, 50, 482, 482],
      ['按钮', 'tight', 0, 0, 800, 600]
    ]
  );
  assert.deepEqual(board.sliceGuides, [42]);
  assert.ok(!board.layers.some((layer) => layer.layerId === guide.id));
  assert.ok(board.layers.some((layer) => layer.layerId === 45));
  assert.equal(guide.visible, true);
  context.png = async () => {
    throw Error('模拟导出中断');
  };
  await assert.rejects(exportBoard, /模拟导出中断/);
  assert.equal(guide.visible, true);
  owner.layers = [owner.layers[2]];
  context.png = async () => Uint8Array.of(1);
  const { bytes, count, boardCount } = await exportBoard();
  assert.equal(count, 0);
  assert.equal(boardCount, 1);
  const empty = unzipSync(bytes);
  assert.deepEqual(Object.keys(empty).sort(), ['manifest.json', 'previews/40.png']);
});

test('全稿导出的进度跨画板累计，重传可复用同一历史状态的交付包', async () => {
  const { runInNewContext } = await import('node:vm');
  const boards = [1, 2].map((id) => ({
    id,
    name: `画板${id}`,
    visible: true,
    layers: [{ id: 10 + id, name: `切图${id}`, visible: true }]
  }));
  const doc = {
    id: 5,
    name: '稿.psd',
    artboards: boards,
    layers: boards,
    activeLayers: [],
    activeHistoryState: { id: 8, docId: 5 }
  };
  const document = feedbackDocument();
  const el = (id) => document.getElementById(id);
  const values = [],
    messages = [];
  let cached,
    renders = 0,
    fail = true;
  const folder = {
    createFile: async () => ({
      read: async () => cached,
      write: async (bytes) => {
        cached = bytes;
      },
      delete: async () => {}
    })
  };
  const modules = {
    photoshop: {
      app: { activeDocument: doc },
      core: {
        executeAsModal(fn, options) {
          assert.equal(options.interactive, true);
          return fn({ reportProgress: () => assert.fail('导出进度应只显示在插件面板') });
        }
      }
    },
    uxp: {
      storage: {
        formats: { binary: 'binary' },
        localFileSystem: { getTemporaryFolder: async () => folder }
      }
    },
    './workbench.js': {
      target: async () => ({ body: { name: doc.name } }),
      stopWatchingImport() {},
      watchImport(id, report) {
        assert.equal(id, 'this-upload');
        assert.equal(el('progress-stage').textContent, '工作台已接收');
        report({ phase: 'done' });
      },
      upload: async (_, bytes, report) => {
        assert.ok(bytes.length);
        assert.equal(el('upload-counts').textContent, '2 个画板 · 2 张切图');
        report(0.5, 2, 2310000);
        assert.equal(el('progress-stage').textContent, '增量上传 · 复用 2 张');
        assert.equal(el('progress-percent').textContent, '50%');
        assert.equal(el('upload-detail').textContent, '传输速度 2.3 MB/s');
        if (fail) throw Error('上传失败');
        return 'this-upload';
      }
    },
    './selection.js': { planSlices: (nodes) => nodes },
    './fflate.js': { strToU8, zipSync }
  };
  const context = { document, require: (name) => modules[name], setTimeout };
  runInNewContext(await fs.readFile('photoshop-panel/panel.js', 'utf8'), context);
  const report = context.reportExport;
  context.reportExport = (...args) => {
    report(...args);
    if (el('progress-stage').textContent === '正在导出') {
      values.push(Number(el('progress-track').getAttribute('aria-valuenow')));
      messages.push(el('upload-detail').textContent);
    }
  };
  const bounds = { left: 0, top: 0, right: 4, bottom: 4 };
  context.descriptor = async () => ({
    bounds,
    artboard: { artboardRect: bounds },
    XMPMetadataAsUTF8: 'xmpMM:DocumentID="test"'
  });
  context.png = async () => {
    renders++;
    return new Uint8Array([1]);
  };
  await context.send('full');
  assert.equal(renders, 4);
  assert.ok(
    messages.some((message) => message.includes('画板 2/2') && message.includes('切图 1/2'))
  );
  assert.deepEqual(
    values,
    [...values].sort((a, b) => a - b)
  );
  assert.equal(el('progress-stage').textContent, '上传未完成');
  assert.equal(el('upload-detail').textContent, '上传失败');
  fail = false;
  await context.send('full');
  assert.equal(renders, 4);
  assert.equal(el('progress-stage').textContent, '解析完成');
  doc.activeHistoryState.id++;
  await context.send('full');
  assert.equal(renders, 8);
});

// Exercise send, both transfer paths and the authenticated job watcher with a deterministic clock.
async function uploadSession(
  jobReplies,
  { XMLHttpRequest, transfer, liveTargets = false, chooseRemovals } = {}
) {
  const document = feedbackDocument();
  const el = (id) => document.getElementById(id);
  const server = 'http://studio.test:3211';
  const name = '首页交付_'.repeat(30) + '最终稿.psb';
  const board = { id: 22, name: '首页' };
  const doc = {
    id: 1,
    name: '源稿.psb',
    artboards: [board],
    activeLayers: [{ id: 31, parent: board }]
  };
  const timers = new Set();
  const requests = [];
  const notifications = new Map();
  const intervals = new Map();
  const projectFiles = [];
  const storage = {
    secureStorage: {
      getItem: async () => Buffer.from(JSON.stringify({ server, token: 'artist' })),
      removeItem: async () => {}
    },
    localFileSystem: {
      getTemporaryFolder: async () => ({ createFile: async () => ({ delete: async () => {} }) })
    }
  };
  const modules = {
    uxp: { storage },
    './workspace-watch.js': () => () => {},
    photoshop: {
      action: {
        batchPlay: async () => [
          { XMPMetadataAsUTF8: '<xmpMM:DocumentID>fixture-psd</xmpMM:DocumentID>' }
        ],
        addNotificationListener: (events, cb) =>
          events.forEach((event) => notifications.set(event, cb))
      },
      app: { activeDocument: doc, documents: [doc] },
      core: { executeAsModal: (fn) => fn({}) }
    },
    './fflate.js': {},
    './selection.js': {},
    './board-removals.js': { chooseRemovals },
    './upload-options.js': await pluginModule('photoshop-panel/upload-options.js')
  };
  let sequence = 0;
  const host = {
    document,
    module: { exports: {} },
    require: (key) => modules[key],
    localStorage: { getItem: (key) => (key === 'server' ? server : null), setItem() {} },
    setInterval(fn, delay) {
      intervals.set(delay, fn);
    },
    clearInterval() {},
    setTimeout(fn) {
      timers.add(fn);
      return fn;
    },
    clearTimeout: (fn) => timers.delete(fn),
    XMLHttpRequest,
    async fetch(url, options) {
      requests.push({ url, ...options });
      if (url.endsWith('/session')) return Response.json({ user: { id: 1, name: '美术' } });
      if (url.endsWith('/design-updates')) return Response.json({ recipients: 2 });
      if (url.endsWith('/projects'))
        return Response.json(liveTargets ? [{ id: 2, name: '项目', permissions: ['upload'] }] : []);
      if (url.endsWith('/groups')) return Response.json([]);
      if (url.endsWith('/documents')) return Response.json(projectFiles);
      if (url.endsWith('/photoshop/removals'))
        return Response.json(
          JSON.parse(options.body).token
            ? { updated: 1 }
            : { token: 'review', boards: [{ asset: 45, name: 'A', names: ['S', 'A'] }] }
        );
      if (url.endsWith('/photoshop/targets'))
        return Response.json(
          JSON.parse(options.body).boards.map(({ layerKey }) => ({
            layerKey,
            exact: layerKey === '22',
            choices: layerKey === '22' ? [{ doc: 7, asset: 12 }] : []
          }))
        );
      if (url.endsWith('/import/jobs'))
        return Response.json({ id: `job-${++sequence}`, token: 'ticket' });
      if (url.endsWith('/upload'))
        return transfer ? transfer() : Response.json({ job: `job-${sequence}` }, { status: 202 });
      if (url.endsWith('/import-jobs')) {
        const reply = await jobReplies.shift()();
        return reply instanceof Response ? reply : Response.json(reply);
      }
      throw Error(`未预期的请求 ${url}`);
    }
  };
  runInNewContext(await fs.readFile('photoshop-panel/workbench.js', 'utf8'), host);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  const workbench = host.module.exports;
  modules['./workbench.js'] = liveTargets
    ? workbench
    : {
        ...workbench,
        boardTargets: async (_source, parts) => ({
          location: { pid: 2 },
          matches: parts.map(({ layerKey }) => ({ layerKey, choices: [] }))
        }),
        target: async () => ({ pid: 2, body: { name } })
      };
  const panel = { document, require: host.require };
  runInNewContext(await fs.readFile('photoshop-panel/panel.js', 'utf8'), panel);
  const exportedScopes = [];
  const exportedBoards = [];
  panel.exportSelection = async (_doc, targets, scope) => {
    exportedScopes.push(scope);
    exportedBoards.push(Array.from(targets, (layer) => layer.id));
    return { bytes: Uint8Array.of(42), boardCount: liveTargets ? targets.length : 2, count: 0 };
  };
  return {
    el,
    name,
    requests,
    timers,
    doc,
    projectFiles,
    workbench,
    notifications,
    pollDocument: () => intervals.get(750)(),
    exportedBoards,
    settle,
    exportedScopes,
    send: (scope = 'full', options) => workbench.run(() => panel.send(scope, options)),
    async tick() {
      assert.equal(timers.size, 1);
      const [poll] = timers;
      timers.delete(poll);
      await poll();
    }
  };
}

test('成功保存自动刷新一次，上传期间的保存会补刷，复制导出和取消保存不会投递', async () => {
  const { requests, notifications, workbench, settle, doc, pollDocument } = await uploadSession(
    [],
    {
      liveTargets: true
    }
  );
  const saved = notifications.get('save');
  const before = requests.length;
  const notify = (stage, other = {}) => saved('save', { saveStage: { _value: stage }, ...other });
  notify('saveBegin');
  notify('saveFailed');
  notify('saveSucceeded', { copy: true });
  assert.equal(requests.length, before);
  notify('saveSucceeded');
  await settle();
  const routes = requests.slice(before).map((req) => new URL(req.url).pathname);
  assert.deepEqual(routes, [
    '/api/projects',
    '/api/projects/2/groups',
    '/api/projects/2/documents'
  ]);
  await workbench.run(async () => {
    notify('saveSucceeded');
    notify('saveSucceeded');
    assert.equal(requests.length, before + 3);
  });
  await settle();
  assert.equal(requests.length, before + 9);
  doc.saved = false;
  pollDocument();
  doc.saved = true;
  pollDocument();
  pollDocument();
  notify('saveSucceeded');
  await settle();
  assert.equal(requests.length, before + 12);
  assert.ok(requests.slice(before).every((req) => req.method === 'GET'));
});

test('多个同名画板分别按来源投递，新画板建档、已有画板追加，失败的画板单独提示', async () => {
  const replies = [
    () => [{ id: 'job-1', phase: 'parsing' }],
    () => [
      { id: 'job-1', phase: 'done' },
      { id: 'job-2', phase: 'error', error: '画板数据无效' }
    ]
  ];
  const { doc, projectFiles, send, el, exportedBoards, requests, settle, tick } =
    await uploadSession(replies, { liveTargets: true });
  projectFiles.push({
    id: 7,
    name: '首页',
    groupId: null,
    creatorId: 1,
    canEdit: true,
    releases: [{ id: 9, revision: 3, confirmed: true }]
  });
  doc.artboards.push({ id: 23, name: '背包' });
  await send('selected', { documentId: doc.id, boardIds: [22, 23], markedOnly: true });
  await settle();
  const tickets = requests
    .filter((req) => req.url.endsWith('/import/jobs'))
    .map((req) => JSON.parse(req.body));
  assert.deepEqual(exportedBoards, [[22], [23]]);
  assert.deepEqual(
    tickets.map(({ name, doc, base, documentName }) => [name, doc, base, documentName]),
    [
      ['首页', 7, 9, '首页'],
      ['背包', undefined, undefined, '背包']
    ]
  );
  assert.equal(el('upload-counts').textContent, '2 个画板 · 0 张切图');
  await tick();
  assert.equal(el('export-progress').getAttribute('data-state'), 'error');
  assert.match(el('upload-detail').textContent, /背包.*画板数据无效/);
  doc.artboards[1].name = '首页';
  replies.push(
    () => [{ id: 'job-3', phase: 'done' }],
    () => [{ id: 'job-4', phase: 'done' }]
  );
  await send('selected', { documentId: doc.id, boardIds: [22, 23] });
  const sameName = requests
    .filter((req) => req.url.endsWith('/import/jobs'))
    .slice(2)
    .map((req) => JSON.parse(req.body));
  assert.deepEqual(
    sameName.map((r) => [r.documentName, r.layerKey, r.targetBoard, r.newBoard]),
    [
      ['首页', '22', 12, false],
      ['首页', '23', undefined, true]
    ]
  );
});

test('整页上传成功后才核对移除，取消或 PS 清单变动可保留网站画板', async (t) => {
  for (const scenario of ['选中', '任务失败', '确认', '取消', '清单变动', '删光画板']) {
    await t.test(scenario, async () => {
      const answers = Promise.withResolvers();
      const result = Promise.withResolvers();
      const { send, doc, requests, settle, el } = await uploadSession([() => result.promise], {
        liveTargets: true,
        chooseRemovals: () => answers.promise
      });
      const empty = scenario === '删光画板';
      doc.artboards = empty ? [] : [{ id: 23, name: 'A' }];
      const start = send(empty ? 'full' : 'selected', {
        documentId: doc.id,
        boardIds: empty ? [] : [23],
        completeInventory: scenario !== '选中'
      });
      const reviews = () =>
        requests
          .filter((r) => r.url.endsWith('/photoshop/removals'))
          .map((r) => JSON.parse(r.body));
      await settle();
      assert.equal(reviews().length, empty ? 1 : 0);
      if (empty) {
        answers.resolve([45]);
        await start;
        assert.equal(requests.filter((r) => r.url.endsWith('/import/jobs')).length, 0);
        assert.deepEqual(
          reviews().map((r) => r.layerKeys),
          [[], []]
        );
        assert.deepEqual(reviews()[1].ids, [45]);
        return;
      }
      await start;
      result.resolve([{ id: 'job-1', phase: scenario === '任务失败' ? 'error' : 'done' }]);
      await settle();
      if (scenario === '任务失败' || scenario === '选中') {
        assert.deepEqual(reviews(), []);
        return;
      }
      assert.deepEqual(
        reviews().map((r) => r.layerKeys),
        [['23']]
      );
      if (scenario === '清单变动') doc.artboards.push({ id: 24, name: 'A' });
      answers.resolve(scenario === '取消' ? [] : [45]);
      await settle();
      if (scenario === '确认') {
        assert.deepEqual(reviews()[1], {
          completeInventory: true,
          sourceId: 'fixture-psd',
          layerKeys: ['23'],
          ids: [45],
          token: 'review'
        });
      } else {
        assert.equal(reviews().length, 1);
        assert.match(
          el('inventory-status').textContent,
          scenario === '取消' ? /已保留/ : /清单已变化/
        );
      }
    });
  }
});

test('202 仅表示已接收，零切图和长文件名在解析、核对及完成后保留', async () => {
  const first = Promise.withResolvers();
  const jobs = [
    () => first.promise,
    () => [{ id: 'job-1', phase: 'parsing', progress: 37 }],
    () => [{ id: 'job-1', phase: 'review' }],
    () => [{ id: 'job-1', phase: 'done', result: { doc: 1, id: 2 } }]
  ];
  const { send, el, tick, settle, timers, name, requests } = await uploadSession(jobs);
  const panel = el('panel-scroll');
  assert.equal(panel.getAttribute('data-upload-feedback'), undefined);
  await send();
  assert.equal(panel.getAttribute('data-upload-feedback'), 'visible');
  assert.equal(el('progress-stage').textContent, '工作台已接收');
  assert.equal(el('upload-counts').textContent, '2 个画板 · 0 张切图');
  first.resolve([
    { id: 'other', phase: 'done', name },
    { id: 'job-1', phase: 'queued', name: 'Photoshop 交付.zip' }
  ]);
  await settle();
  assert.equal(el('upload-detail').textContent, '等待工作台解析');
  await tick();
  assert.equal(el('progress-stage').textContent, '工作台正在解析');
  assert.equal(el('progress-track').getAttribute('aria-valuenow'), '37');
  await tick();
  assert.equal(el('progress-stage').textContent, '等待核对');
  await tick();
  assert.equal(el('progress-stage').textContent, '解析完成');
  assert.match(el('upload-detail').textContent, /草稿/);
  assert.equal(el('upload-name').title, name);
  assert.equal(el('upload-name').textContent, name);
  assert.equal(el('upload-counts').textContent, '2 个画板 · 0 张切图');
  assert.equal(timers.size, 0);
  const polls = requests.filter((r) => r.url.endsWith('/api/import-jobs'));
  assert.equal(polls.length, 4);
  assert.ok(polls.every((r) => r.method === 'GET' && r.headers.Authorization === 'Bearer artist'));
  assert.equal(panel.getAttribute('data-upload-feedback'), 'visible');
  assert.equal(el('upload-success').style.display, 'flex');
  assert.ok(!requests.some((r) => r.url.endsWith('/design-updates')));
  await el('notify-members').onclick();
  await el('notify-members').onclick();
  const messages = requests.filter((r) => r.url.endsWith('/design-updates'));
  assert.equal(messages.length, 1);
  assert.deepEqual(JSON.parse(messages[0].body), { jobs: ['job-1'] });
  assert.equal(el('notification-status').textContent, '已通知 2 位项目成员');
  await el('disconnect').onclick();
  assert.equal(panel.getAttribute('data-upload-feedback'), undefined);
});

test('重复上传按新作业 ID 跟踪，迟到的旧响应不能覆盖本次失败原因', async () => {
  const old = Promise.withResolvers();
  const error = '直接投递需要插件导出的选区或完整文档。';
  const jobs = [
    () => old.promise,
    () => [{ id: 'job-2', phase: 'error', error }],
    () => [{ id: 'job-3', phase: 'done', result: { duplicate: true } }]
  ];
  const { send, el, settle, requests, timers } = await uploadSession(jobs);
  await send();
  await send();
  await settle();
  old.resolve([{ id: 'job-1', phase: 'done' }]);
  await settle();
  assert.equal(el('export-progress').getAttribute('data-state'), 'error');
  assert.equal(el('progress-stage').textContent, '工作台导入失败');
  assert.equal(el('upload-detail').textContent, error);
  assert.equal(el('progress-percent').textContent, '');
  await send();
  await settle();
  assert.equal(el('export-progress').getAttribute('data-state'), 'done');
  assert.match(el('upload-detail').textContent, /已沿用已有版本/);
  assert.equal(requests.filter((r) => r.url.endsWith('/upload')).length, 3);
  assert.equal(timers.size, 0);
});

test('断线只重查已接收的作业，结果移出列表后保留未确认提示', async () => {
  const jobs = [
    () => {
      throw Error('offline');
    },
    () => [{ id: 'job-1', phase: 'parsing', progress: 18 }],
    () => [],
    () => [],
    () => []
  ];
  const { send, el, tick, settle, timers, requests } = await uploadSession(jobs);
  await send();
  await settle();
  assert.match(el('upload-detail').textContent, /正在重试/);
  await tick();
  assert.equal(el('progress-percent').textContent, '18%');
  for (let i = 0; i < 3; i++) await tick();
  assert.equal(el('progress-stage').textContent, '工作台已接收');
  assert.match(el('upload-detail').textContent, /核对结果/);
  assert.equal(timers.size, 0);
  assert.equal(requests.filter((r) => r.url.endsWith('/upload')).length, 1);
});

test('XHR 发完字节后等待 202，服务器拒收时显示传输错误', async () => {
  let xhr;
  class Transfer {
    upload = {};
    open() {}
    setRequestHeader() {}
    send() {
      xhr = this;
      this.upload.onload();
    }
  }
  const { send, el, settle, requests } = await uploadSession([], {
    XMLHttpRequest: Transfer
  });
  const pending = send();
  await settle();
  assert.equal(el('progress-stage').textContent, '等待接收确认');
  xhr.status = 409;
  xhr.responseText = JSON.stringify({ error: '投递已失效，请从工作台重新发起' });
  xhr.onload();
  await pending;
  assert.equal(el('progress-stage').textContent, '上传未完成');
  assert.equal(el('upload-detail').textContent, '投递已失效，请从工作台重新发起');
  assert.equal(requests.filter((r) => r.url.endsWith('/api/import-jobs')).length, 0);
});

test('插件保留低速上传，工作台报告中断后结束等待，重试使用新任务', async () => {
  let aborted = 0;
  let attempt = 0;
  class Transfer {
    upload = {};
    open() {}
    setRequestHeader() {}
    send() {
      if (++attempt === 1) return;
      this.status = 202;
      this.onload();
    }
    abort() {
      aborted++;
      this.onabort();
    }
  }
  const pending = () => [{ id: 'job-1', phase: 'uploading', progress: 1 }];
  const error = '上传中断，连续 120 秒未收到数据，请检查网络后重新上传。';
  const jobs = [
    pending,
    pending,
    () => [{ id: 'job-1', phase: 'error', error }],
    () => [{ id: 'job-2', phase: 'done', result: {} }]
  ];
  const { send, settle, tick, el, timers } = await uploadSession(jobs, {
    XMLHttpRequest: Transfer
  });
  const first = send();
  await settle();
  await tick();
  await tick();
  assert.equal(aborted, 0);
  await tick();
  await first;
  assert.equal(aborted, 1);
  assert.equal(el('upload-detail').textContent, error);
  assert.equal(timers.size, 0);
  await send();
  await settle();
  assert.equal(el('progress-stage').textContent, '解析完成');
  assert.equal(timers.size, 0);
});

test('插件 fetch 收到 408 时显示重传提示并停止轮询', async () => {
  const { send, el, timers } = await uploadSession([], {
    transfer: () => new Response('', { status: 408 })
  });
  await send();
  assert.equal(el('progress-stage').textContent, '上传未完成');
  assert.match(el('upload-detail').textContent, /120 秒.*重新上传/);
  assert.equal(timers.size, 0);
});

test('旧工作台拒绝查询状态时，full、layers 和 selected 均按原范围上传一次', async () => {
  const forbidden = () => Response.json({ error: '插件会话仅可用于素材投递' }, { status: 403 });
  const { send, el, settle, requests, timers, exportedScopes } = await uploadSession([
    forbidden,
    () => new Response('Forbidden', { status: 403 }),
    forbidden
  ]);
  const scopes = ['full', 'layers', 'selected'];
  for (const [index, scope] of scopes.entries()) {
    const start = requests.length;
    await send(scope, scope === 'selected' ? { documentId: 1, boardIds: [22] } : undefined);
    await settle();
    assert.deepEqual(
      requests.slice(start).map((r) => `${r.method} ${new URL(r.url).pathname}`),
      [
        'POST /api/projects/2/import/jobs',
        `POST /transfer/job-${index + 1}/upload`,
        'GET /api/import-jobs'
      ]
    );
    assert.equal(el('progress-stage').textContent, '工作台已接收');
    assert.match(el('upload-detail').textContent, /到工作台核对结果/);
    assert.equal(timers.size, 0);
  }
  assert.deepEqual(exportedScopes, scopes);
});

test('速度查询和收包后的状态查询遇到 403 时停止轮询，已发起的上传可正常完成', async () => {
  const receipt = Promise.withResolvers();
  const forbidden = () => Response.json({ error: '插件会话仅可用于素材投递' }, { status: 403 });
  const jobs = [forbidden, forbidden];
  const { send, el, settle, timers, tick, requests } = await uploadSession(jobs, {
    transfer: () => receipt.promise
  });
  const pending = send();
  await settle();
  await tick();
  assert.equal(timers.size, 0);
  receipt.resolve(Response.json({ job: 'job-1' }, { status: 202 }));
  await pending;
  await settle();
  assert.equal(el('progress-stage').textContent, '工作台已接收');
  assert.match(el('upload-detail').textContent, /到工作台核对结果/);
  assert.match(el('upload-detail').textContent, /升级工作台/);
  assert.equal(timers.size, 0);
  assert.equal(jobs.length, 0);
  assert.equal(requests.filter((r) => r.url.endsWith('/upload')).length, 1);
});

test('单张图层直投仅生成所选 PNG，读取剪贴依赖并跳过其他组和画板预览', async () => {
  const { runInNewContext } = await import('node:vm');
  const selection = { exports: {} };
  runInNewContext(await fs.readFile('photoshop-panel/selection.js', 'utf8'), { module: selection });
  const bounds = { left: 0, top: 0, right: 8, bottom: 8 };
  const owner = { id: 40, name: 'home', visible: true };
  const group = { id: 41, name: '工具栏', parent: owner, visible: true };
  const target = { id: 10, name: '加号', parent: group, visible: true };
  const overlay = { id: 11, name: '高光', parent: group, visible: true };
  group.layers = [overlay, target, { id: 12 }];
  owner.layers = [{ id: 111 }, group];
  const doc = { id: 99, name: 'home.psd', artboards: [owner], layers: [owner] };
  const modules = {
    photoshop: {},
    uxp: { storage: {} },
    './selection.js': selection.exports,
    './fflate.js': { zipSync, strToU8 }
  };
  const context = { require: (key) => modules[key], document: feedbackDocument() };
  runInNewContext(await fs.readFile('photoshop-panel/panel.js', 'utf8'), context);
  context.descriptor = async (ref, prop) => {
    if (prop === 'XMPMetadataAsUTF8') return { XMPMetadataAsUTF8: 'xmpMM:DocumentID="single"' };
    if (prop === 'artboard') return { artboard: { artboardRect: bounds } };
    assert.ok([10, 11].includes(ref._id));
    return { bounds, group: ref._id === 11 };
  };
  let renders = 0;
  context.png = async (_, area, item, layer, file, overlays) => {
    assert.equal(layer, target);
    assert.equal(overlays.length, 1);
    assert.equal(overlays[0].layer, overlay);
    renders++;
    return Uint8Array.of(42);
  };
  const result = await context.renderSelection(doc, [target], 'layers', {}, {});
  const files = unzipSync(result.bytes);
  assert.deepEqual(Object.keys(files).sort(), ['manifest.json', 'slices/40/加号_10.png']);
  const [board] = JSON.parse(Buffer.from(files['manifest.json']).toString()).artboards;
  assert.deepEqual(
    board.layers.map((l) => l.layerId),
    [10]
  );
  assert.equal(board.preview, undefined);
  assert.equal(renders, 1);
});

test('多选按画板导出切图，同一剪贴栈只渲染一次，明确选中的整板单独生成预览', async () => {
  const { runInNewContext } = await import('node:vm');
  const selection = { exports: {} };
  runInNewContext(await fs.readFile('photoshop-panel/selection.js', 'utf8'), { module: selection });
  const bounds = { left: 0, top: 0, right: 8, bottom: 8 };
  function layer(id, parent, visible = true) {
    const part = { id, name: `L${id}`, parent, visible };
    if (parent) (parent.layers ??= []).push(part);
    return part;
  }
  const home = layer(100),
    popup = layer(200);
  const group = layer(101, home, false);
  const clip = layer(10, group),
    base = layer(11, group);
  const other = layer(13, home);
  layer(999, layer(998, home));
  const icon = layer(21, popup);
  layer(22, popup);
  const doc = { id: 77, name: 'test.psd', artboards: [home, popup], layers: [home, popup] };
  const modules = {
    photoshop: {},
    uxp: { storage: {} },
    './selection.js': selection.exports,
    './fflate.js': { zipSync, strToU8 }
  };
  const context = { require: (key) => modules[key], document: feedbackDocument() };
  runInNewContext(await fs.readFile('photoshop-panel/panel.js', 'utf8'), context);
  context.descriptor = async (ref, prop) => {
    if (prop === 'XMPMetadataAsUTF8') return { XMPMetadataAsUTF8: 'xmpMM:DocumentID="multi"' };
    if (prop === 'artboard') return { artboard: { artboardRect: bounds } };
    assert.ok(![998, 999].includes(ref._id));
    return { bounds, group: ref._id === clip.id };
  };
  const rendered = [];
  context.png = async (_, area, item, part, file, overlays) => {
    rendered.push(part?.id ?? `preview-${item.id}`);
    if (part === base)
      assert.deepEqual(
        Array.from(overlays, (o) => o.layer.id),
        [clip.id]
      );
    return Uint8Array.of(42);
  };
  async function sendSelected(parts) {
    rendered.length = 0;
    const { bytes } = await context.renderSelection(doc, parts, 'layers', {}, {});
    const files = unzipSync(bytes);
    const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
    return { files, boards: manifest.artboards };
  }
  const { files, boards } = await sendSelected([base, clip, other, icon]);
  assert.deepEqual(Object.keys(files).sort(), [
    'manifest.json',
    'slices/100/L11_11.png',
    'slices/100/L13_13.png',
    'slices/200/L21_21.png'
  ]);
  assert.deepEqual(rendered, [11, 13, 21]);
  assert.ok(boards.every((b) => b.preview === undefined));
  assert.equal(boards[0].slices[0].hidden, true);
  assert.equal(boards[0].slices[0].parentId, group.id);
  const mixed = await sendSelected([group, base, popup, icon]);
  assert.deepEqual(rendered, [11, 'preview-200', 21, 22]);
  assert.equal(mixed.boards[0].preview, undefined);
  assert.ok(mixed.files[mixed.boards[1].preview]);
});
