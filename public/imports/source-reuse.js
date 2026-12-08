import { api } from '../shared/ui.js';

export async function prepareSource(url, data, file, report) {
  if (!/\.ps[db]$/i.test(file.name) || !file.size) return;
  report('正在查找项目已有源稿…');
  const basis = await api(url + '/basis', { name: file.name, base: data.get('base') });
  if (!basis) return;
  const worker = new Worker(new URL('./source-diff-worker.js', import.meta.url), {
    type: 'module'
  });
  try {
    const diff = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.ranges) resolve(data);
        else report(`正在比对本地源稿 ${data.progress}%`);
      };
      worker.onerror = reject;
      worker.postMessage({ file, basis });
    });
    if (diff.uploaded === file.size) return;
    data.set(
      'source',
      new Blob(diff.uploads.map(([start, end]) => file.slice(start, end))),
      file.name
    );
    data.set('ranges', JSON.stringify(diff.ranges));
    data.set('sourceSize', file.size);
    data.set('reuseRelease', basis.release);
    data.set('reuseHash', basis.hash);
    return diff.uploaded === 0
      ? '已复用全部源稿数据'
      : `仅上传差异 ${(diff.uploaded / 1048576).toFixed(2)} MB`;
  } finally {
    worker.terminate();
  }
}
