import { api, el } from '../shared/ui.js';

export function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes,
    unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return `${Number(size.toFixed(2))} ${units[unit]}`;
}

export function storageLabel(release, cls) {
  const label = el('span', '…', cls);
  label.dataset.storage = release ?? 'total';
  return label;
}

export async function loadStorage(body, doc) {
  let usage;
  try {
    usage = await api(`/documents/${doc}/storage`);
  } catch {
    // Other delivery and comparison actions remain available when statistics fail.
  }
  for (const label of body.querySelectorAll('[data-storage]')) {
    const id = label.dataset.storage;
    if (id === 'total') {
      label.textContent = usage ? `总占用 ${formatBytes(usage.total)}` : '总占用暂不可用';
      label.title =
        '当前可见版本引用的源稿、预览和切图按实际内容去重，单位按 1000 换算。仅统计文件内容。';
      continue;
    }
    const entry = usage?.releases[id];
    if (!entry) {
      label.textContent = '占用暂不可用';
      continue;
    }
    label.textContent = `${entry.reconstructed ? '≈' : ''}+${formatBytes(entry.bytes)}`;
    label.title =
      `${entry.bytes.toLocaleString()} 字节。` +
      (entry.reconstructed
        ? '旧版回算：此文件现存版本中，首次引用这些内容的版本。'
        : '此次交付新写入并保留的文件内容，共享数据仅在首次写入时计入。');
    label.setAttribute('aria-label', `新增存储 ${label.textContent}`);
  }
}
