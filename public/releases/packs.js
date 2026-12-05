import { api, el, notice, button, link, input, field, modal, close, form } from '../shared/ui.js';
import { filePicker } from '../imports/file-picker.js';

export function boardPacks(parent, row, board, permissions, canAttach, reload) {
  const base = `/releases/${row.id}/boards/${board.id}/packs`;
  if (canAttach)
    parent.append(
      button('挂接普通切图包', () => {
        const body = modal('挂接普通切图包'),
          name = input('name'),
          file = input('file', 'file');
        const context = el('div', null, 'pack-context');
        context.append(el('strong', board.name), el('small', `交付 V${row.number}`));
        body.append(context);
        name.required = file.required = true;
        name.placeholder = '例如：导航图标';
        file.accept = '.zip';
        let suggestedName = '';
        file.addEventListener('change', () => {
          const next = (file.files[0]?.name ?? '').replace(/\.zip$/i, '');
          if (!name.value.trim() || name.value === suggestedName) name.value = next;
          suggestedName = next;
          body.querySelector('.error').textContent = '';
        });
        form(
          body,
          '保存切图包草稿',
          async (data) => {
            data.set('revision', row.revision);
            const result = await api(base, data);
            close();
            await reload(result);
            notice(result.duplicate ? '切图包内容相同' : '切图包已保存为草稿');
          },
          '正在检查切图包…'
        )(
          filePicker(file, 'pack').label,
          field('切图包名称', name),
          el('small', '保存后生成交付草稿，确认交付后研发可下载。同名包会在新版中替换。', 'muted')
        );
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
