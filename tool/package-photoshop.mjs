import fs from 'node:fs/promises';
import { zipSync } from 'fflate';

const root = new URL('../', import.meta.url);
const entries = {};
for (const file of [
  'manifest.json',
  'index.html',
  'panel.css',
  'panel.js',
  'panel-init.js',
  'slice-marks.js',
  'upload-options.js',
  'board-removals.js',
  'workbench.js',
  'selection.js',
  'render-cache.js',
  'delta.js'
]) {
  entries[file] = await fs.readFile(new URL(`photoshop-panel/${file}`, root));
}
for (const name of await fs.readdir(new URL('photoshop-panel/icons/', root))) {
  entries[`icons/${name}`] = await fs.readFile(new URL(`photoshop-panel/icons/${name}`, root));
}
entries['sha256.js'] = await fs.readFile(new URL('public/vendor/sha256.js', root));
entries['workspace-watch.js'] = await fs.readFile(
  new URL('public/shared/workspace-watch.js', root)
);
entries['sha256-LICENSE.txt'] = await fs.readFile(new URL('public/vendor/sha256-LICENSE', root));
entries['fflate.js'] = await fs.readFile(new URL('node_modules/fflate/umd/index.js', root));
entries['fflate-LICENSE.txt'] = await fs.readFile(new URL('node_modules/fflate/LICENSE', root));
const options = { level: 6, mtime: new Date(2025, 0, 1) };
for (const [name, files] of [
  ['GameUI-Delivery.ccx', entries],
  ['GameUI-Delivery.zip', { 'GameUI-Delivery': entries }]
]) {
  await fs.writeFile(new URL(`public/photoshop/${name}`, root), zipSync(files, options));
}
