import fs from 'node:fs/promises';
import { zipSync } from 'fflate';

const root = new URL('../', import.meta.url);
const entries = {};
for (const file of ['manifest.json', 'index.html', 'panel.js', 'workbench.js']) {
  entries[file] = await fs.readFile(new URL(`photoshop-panel/${file}`, root));
}
entries['fflate.js'] = await fs.readFile(new URL('node_modules/fflate/umd/index.js', root));
entries['fflate-LICENSE.txt'] = await fs.readFile(new URL('node_modules/fflate/LICENSE', root));
await fs.writeFile(
  new URL('public/photoshop/GameUI-Delivery.ccx', root),
  zipSync(entries, {
    level: 6,
    mtime: new Date(2025, 0, 1)
  })
);
