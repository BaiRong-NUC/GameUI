import {
  $,
  api,
  el,
  notice,
  button,
  link,
  input,
  field,
  modal,
  close,
  form
} from '../shared/ui.js';

export function boardPacks(parent, row, board, permissions, latest, reload) {
  const base = `/releases/${row.id}/boards/${board.id}/packs`;
  if (permissions.includes('upload') && latest)
    parent.append(
      button('挂接普通切图包', () => {
        const body = modal('挂接普通切图包'),
          name = input('name'),
          file = input('file', 'file');
        body.append(
          el(
            'p',
            `基于交付 V${row.number} · ${board.name} V${board.number}。同名包更新后形成新草稿。`
          )
        );
        name.required = file.required = true;
        file.accept = '.zip';
        form(body, '保存切图包草稿', async (data) => {
          data.set('revision', row.revision);
          const result = await api(base, data);
          close();
          await reload(result);
          notice(result.duplicate ? '切图包内容相同' : '切图包已保存为草稿');
        })(field('切图包名称', name), field('普通切图 ZIP', file));
      })
    );
  if (!permissions.includes('slice')) return;
  for (const pack of board.packs ?? [])
    parent.append(
      button(`${pack.name}（${pack.count} 张）`, async () => {
        const route = base + '/' + pack.id,
          files = await api(route),
          body = modal(pack.name),
          picked = new Set();
        const download = link('下载整包', '/api' + route + '/download', 'button primary');
        for (const file of files) {
          const cb = input('file', 'checkbox');
          cb.onchange = () => {
            if (cb.checked) picked.add(file.id);
            else picked.delete(file.id);
            download.textContent = picked.size ? `下载所选 ${picked.size} 张` : '下载整包';
            download.href =
              '/api' + route + '/download' + (picked.size ? '?ids=' + [...picked].join(',') : '');
          };
          const line = el('section', null, 'history-line');
          line.append(
            field(`${file.name} · ${file.width} × ${file.height}`, cb),
            link('下载单张', `/api${route}/files/${file.id}`)
          );
          body.append(line);
        }
        body.append(download);
      })
    );
}
