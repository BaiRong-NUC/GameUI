import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { zipSync, strToU8 } from 'fflate';
import { service } from './service.js';

test('Photoshop 选区直接投递支持无画板文档，追加时保留未选切图', async (t) => {
  const root = path.resolve('.test-runs');
  await fs.mkdir(root, { recursive: true });
  const server = service(await fs.mkdtemp(path.join(root, 'ps-transfer-')));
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
  async function deliver(slices, target = {}) {
    const manifest = {
      kind: 'gameui-photoshop-delivery',
      schemaVersion: 2,
      scope: 'layers',
      documentId: 'sample',
      document: '示例.psd',
      coordinateSpace: 'document-pixels-to-artboard',
      artboards: [{ ...board, slices }]
    };
    const zip = zipSync({
      'preview.png': png,
      ...Object.fromEntries(slices.map((s) => [s.file, png])),
      'manifest.json': strToU8(JSON.stringify(manifest))
    });
    const ticket = await api(`/projects/${project.id}/import/jobs`, {
      format: 'plugin',
      note: '美术选区',
      ...target
    });
    const send = () =>
      fetch(`${server.url}/transfer/${ticket.id}/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip', 'X-Upload-Ticket': ticket.token },
        body: zip
      });
    const response = await send();
    assert.equal(response.status, 202, await response.text());
    assert.equal((await send()).status, 409);
    for (let attempt = 0; attempt < 200; attempt++) {
      const job = (await api('/import-jobs')).find((j) => j.id === ticket.id);
      assert.notEqual(job.phase, 'error', job.error);
      if (job.phase === 'done') {
        assert.equal(job.progress, 100);
        return job.result;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail('等待直投交付超时');
  }
  const original = await deliver([slice(10, '主页'), slice(11, '播放')]);
  await api(`/releases/${original.id}/confirm`, {});
  const update = await deliver([slice(11, '开始游戏')], { doc: original.doc, base: original.id });
  const release = await api(`/releases/${update.id}`);
  const slices = release.items
    .filter((i) => i.kind === 'slice')
    .sort((a, b) => a.key.localeCompare(b.key));
  assert.deepEqual(
    slices.map((s) => s.name),
    ['主页', '开始游戏']
  );
  assert.equal(slices[1].board, 'image');
  assert.deepEqual(slices[1].center, { x: 2, y: 3 });
});
