import fs from 'node:fs';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import sharp from 'sharp';

// A and B share one PS document. Slice #110 keeps its identity when moved or recoloured.
export async function boardMoveFixture() {
  async function png(background) {
    return sharp({ create: { width: 2, height: 2, channels: 4, background } })
      .png()
      .toBuffer();
  }
  const preview = await png('#444444'),
    original = await png('#dd3311'),
    moved = await png('#3366cc'),
    updated = await png('#227744');
  function pack(boards, owner, bytes, scope) {
    const entries = {};
    const artboards = boards.map((name) => {
      const id = name === 'A' ? '10' : '11',
        board = { id, name, width: 2, height: 2, preview: `previews/${id}.png`, slices: [] };
      entries[board.preview] = preview;
      if (name === owner) {
        const file = `slices/${id}/110.png`;
        board.slices.push({
          layerId: 110,
          name: '图标',
          file,
          x: 0,
          y: 0,
          width: 2,
          height: 2,
          mode: 'frame'
        });
        entries[file] = bytes;
      }
      return board;
    });
    entries['manifest.json'] = strToU8(
      JSON.stringify({
        kind: 'gameui-photoshop-delivery',
        schemaVersion: 1,
        document: '跨板测试.psd',
        coordinateSpace: 'document-pixels-to-artboard',
        scope,
        artboards
      })
    );
    return zipSync(entries);
  }
  return { pack, original, moved, updated };
}

// Re-create what a selected-board export carries: its preview, its slices and manifest.
export function scopePackage(
  file,
  { scope, single = false, omitSlice = false, title = '范围验收.psd' } = {}
) {
  const original = unzipSync(fs.readFileSync(file));
  const location = Object.keys(original).find((name) => name.endsWith('manifest.json'));
  const prefix = location.slice(0, -'manifest.json'.length);
  const manifest = JSON.parse(strFromU8(original[location]).replace(/^\uFEFF/, ''));
  manifest.document = title;
  if (scope === undefined) delete manifest.scope;
  else manifest.scope = scope;
  if (single) manifest.artboards = manifest.artboards.slice(0, 1);
  if (omitSlice) manifest.artboards[0].slices.pop();
  const entries = { 'manifest.json': strToU8(JSON.stringify(manifest)) };
  for (const board of manifest.artboards) {
    for (const name of [board.preview, ...board.slices.map((s) => s.file)])
      entries[name] = original[prefix + name];
  }
  return zipSync(entries);
}
