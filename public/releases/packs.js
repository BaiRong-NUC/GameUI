import { apiUrl, api, el, button, link, input, field, modal } from '../shared/ui.js';
import { canDownloadSlices } from '../shared/delivery-slices.js';

export function boardPacks(parent, row, board, permissions) {
  const base = `/releases/${row.id}/boards/${board.id}/packs`;
  if (!canDownloadSlices(permissions, row)) return;
  for (const pack of board.packs ?? [])
    parent.append(
      button(`${pack.name}（${pack.count} 张）`, async () => {
        const route = base + '/' + pack.id,
          files = await api(route),
          body = modal(pack.name),
          picked = new Set();
        const download = link('下载整包', apiUrl(route + '/download'), 'button primary');
        for (const file of files) {
          const cb = input('file', 'checkbox');
          cb.onchange = () => {
            if (cb.checked) picked.add(file.id);
            else picked.delete(file.id);
            download.textContent = picked.size ? `下载所选 ${picked.size} 张` : '下载整包';
            download.href =
              apiUrl(route + '/download') + (picked.size ? '?ids=' + [...picked].join(',') : '');
          };
          const line = el('section', null, 'history-line');
          line.append(
            field(`${file.name} · ${file.width} × ${file.height}`, cb),
            link('下载单张', apiUrl(`${route}/files/${file.id}`))
          );
          body.append(line);
        }
        body.append(download);
      })
    );
}
