import { readFileSync, watchFile } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { reject } from '../infra/storage.js';

const packages = new URL('../../public/photoshop/', import.meta.url);
const zip = new URL('GameUI-Delivery.zip', packages);
const ccx = new URL('GameUI-Delivery.ccx', packages);

function manifest(file, path) {
  const entries = unzipSync(readFileSync(file), { filter: (entry) => entry.name === path });
  return JSON.parse(strFromU8(entries[path]));
}

export function installPluginUpdates(app, s) {
  s.run(`CREATE TABLE IF NOT EXISTS plugin_updates(job TEXT PRIMARY KEY, version TEXT NOT NULL UNIQUE,
    created TEXT NOT NULL)`);
  s.run(`CREATE TABLE IF NOT EXISTS plugin_recipients(uid INTEGER REFERENCES users ON DELETE CASCADE,
    job TEXT REFERENCES plugin_updates ON DELETE CASCADE, isRead INTEGER NOT NULL DEFAULT 0,
    dismissed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,job))`);

  let current;
  function refresh() {
    try {
      // Both download formats must describe the same release before anyone is notified.
      const plugin = manifest(zip, 'GameUI-Delivery/manifest.json');
      const installer = manifest(ccx, 'manifest.json');
      const { version, name, host } = plugin;
      if (!version || version !== installer.version || plugin.id !== installer.id) {
        current = null;
        return;
      }
      const minVersion = host.minVersion;
      const job = `plugin:${version}`;
      s.transaction(() => {
        const added = s.run(
          'INSERT INTO plugin_updates(job,version,created) VALUES(?,?,?) ON CONFLICT(job) DO NOTHING',
          job,
          version,
          new Date().toISOString()
        );
        if (added.changes)
          s.run(
            'INSERT INTO plugin_recipients(uid,job) SELECT id,? FROM users WHERE removed=0',
            job
          );
      });
      current = { version, name, minVersion };
    } catch (error) {
      current = null;
      console.error('PS 插件更新检查失败', error.message);
    }
  }
  refresh();
  for (const file of [zip, ccx]) watchFile(file, { persistent: false }, refresh);
  app.get('/api/photoshop/plugin', (req, res) => {
    if (!current) reject(503, '插件安装包暂不可用，请稍后重试。');
    res.json(current);
  });
}
