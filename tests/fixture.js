import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

async function synthetic() {
  const entries = {},
    artboards = [];
  for (let i = 0; i < 2; i++) {
    const id = String(10 + i),
      preview = `previews/${id}.png`,
      board = {
        id,
        name: `画板 ${i + 1}`,
        width: 100,
        height: 100,
        x: 110 * i,
        y: 0,
        preview,
        slices: [],
        layers: [{ layerId: 300 + i, name: '背景', x: 0, y: 0, width: 100, height: 100 }]
      };
    entries[preview] = await sharp({
      create: { width: 100, height: 100, channels: 3, background: '#697f60' }
    })
      .png()
      .toBuffer();
    for (let j = 0; j < 2; j++) {
      const layerId = 100 + i * 10 + j,
        name = '图标 ' + layerId,
        file = `slices/${id}/${name}_${layerId}.png`;
      entries[file] = await sharp({
        create: { width: 20, height: 20, channels: 4, background: '#efd185' }
      })
        .png()
        .toBuffer();
      board.slices.push({
        name,
        layerId,
        file,
        width: 20,
        height: 20,
        x: 10 * j,
        y: 10 * j,
        mode: 'frame'
      });
    }
    artboards.push(board);
  }
  entries['manifest.json'] = strToU8(
    JSON.stringify({
      kind: 'gameui-photoshop-delivery',
      schemaVersion: 1,
      document: '示范文件.psd',
      coordinateSpace: 'document-pixels-to-artboard',
      artboards
    })
  );
  return zipSync(entries);
}
export async function fixture(dir) {
  const original = process.env.GAMEUI_FIXTURE || 'arts/雾岭勘探/雾岭勘探-交付.zip',
    psd = original.replace(/-交付\.zip$/i, '.psd');
  if (process.env.GAMEUI_FIXTURE && !fs.existsSync(original)) throw Error('指定的样例文件不存在');
  const real = fs.existsSync(original),
    v1 = path.join(dir, 'V1.zip'),
    v2 = path.join(dir, 'V2.zip');
  if (real) fs.copyFileSync(original, v1);
  else fs.writeFileSync(v1, await synthetic());
  let source;
  if (real && psd !== original && fs.existsSync(psd)) {
    source = path.join(dir, path.basename(psd));
    fs.copyFileSync(psd, source);
  }
  const entries = unzipSync(fs.readFileSync(v1)),
    manifest = Object.keys(entries).find((n) => n.endsWith('manifest.json')),
    m = JSON.parse(strFromU8(entries[manifest]).replace(/^\uFEFF/, ''));
  const first = m.artboards[0].slices[0],
    filename = manifest.slice(0, -13) + first.file;
  // Recolour RGB, preserving alpha and transparent padding exactly.
  entries[filename] = await sharp(entries[filename])
    .ensureAlpha()
    .linear([0, 0, 0, 1], [220, 65, 130, 0])
    .png()
    .toBuffer();
  fs.writeFileSync(v2, zipSync(entries));
  return { v1, v2, source, real, key: String(first.layerId), original: real ? original : null };
}
