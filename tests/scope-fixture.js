import fs from 'node:fs';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';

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
