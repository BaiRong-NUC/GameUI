import { readFileSync, watchFile } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { reject } from '../infra/storage.js';

const packages = new URL('../../public/photoshop/', import.meta.url);
const zip = new URL('GameUI-Delivery.zip', packages);
const ccx = new URL('GameUI-Delivery.ccx', packages);

// 信箱会同时展示历史版本，每封通知按发布时的版本取正文。
export function pluginUpdateNote(version, server) {
  if (version === '1.12.3')
    return [
      '支持 Photoshop 2023（24.0）及以上版本，修复了旧版面板无响应、画板列表无法滚动和预览导出失败的问题。',
      '登录页新增「测试连接」，无需输入账号密码即可检查工作台连接。连接失败时，插件会自动尝试备用方式。',
      `本次连接失败由防火墙拦截引起。若浏览器能打开工作台，插件却连不上，请联系管理员检查 Photoshop.exe 的出站规则，允许它通过 TCP 访问 ${server}，再点「测试连接」。`,
      '更新时请保存设计稿并退出 Photoshop。点击下方「下载最新版插件」，解压 ZIP，用 GameUI-Delivery 文件夹替换 Photoshop 安装目录下 Plug-ins 中的同名文件夹，再启动 Photoshop。'
    ].join('\n\n');
  return '请下载新版 GameUI 交付插件，安装后重启 Photoshop。';
}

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
