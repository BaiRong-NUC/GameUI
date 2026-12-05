import { spawn } from 'node:child_process';
import { once } from 'node:events';

export function service(data, cwd) {
  let child, url;
  async function start() {
    child = spawn(process.execPath, ['server/main.js'], {
      cwd,
      env: { ...process.env, GAMEUI_HOST: '127.0.0.1', GAMEUI_DATA: data, GAMEUI_PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    child.stderr.on('data', (b) => {
      if (!String(b).includes('ExperimentalWarning') && !String(b).includes('trace-warnings'))
        process.stderr.write(b);
    });
    const first = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => {
        throw Error('服务启动失败');
      })
    ]);
    url = String(first[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  }
  async function stop() {
    if (!child || child.exitCode !== null) return;
    const done = once(child, 'exit');
    child.kill();
    await done;
  }
  return {
    start,
    stop,
    get url() {
      return url;
    }
  };
}
