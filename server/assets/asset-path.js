import { reject, text } from '../infra/storage.js';

export function safePath(input) {
  const name = text(input, '文件路径', 240);
  if (name.split('/').some((p) => !p || p === '.' || p === '..' || /[\\:*?"<>|\x00-\x1f]/.test(p)))
    reject(400, '切图路径无效');
  return name;
}
