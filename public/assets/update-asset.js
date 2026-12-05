import { api, el, notice, input, field, modal, close, form } from '../shared/ui.js';
import { kindName } from './asset-info.js';

export function updateAsset(doc, row, item, onDone) {
  const body = modal('更新此' + kindName[item.kind]),
    name = input('name', 'text', item.name),
    path = input('path', 'text', item.path),
    file = input('file', 'file'),
    note = input('note');
  body.append(
    el('strong', `${doc.name} / 交付 V${row.number} / ${item.name} · 素材 V${item.number}`),
    el('p', item.path, 'mono')
  );
  if (item.kind === 'source')
    body.append(
      el(
        'p',
        '仅改名或移目录时，请保留与源稿格式一致的后缀。选择替换文件后会同步更新后缀。',
        'muted'
      )
    );
  file.accept = item.kind === 'source' ? '.psd,.psb,.png,.jpg,.jpeg,.webp' : '.png';
  note.required = true;
  name.required = true;
  path.required = true;
  form(body, '保存为草稿', async (values) => {
    values.set('base', row.id);
    values.set('head', doc.releases[0].id);
    if (!file.files.length) values.delete('file');
    const r = await api(`/documents/${doc.id}/assets/${item.id}`, values);
    close();
    await onDone(r);
    notice(r.duplicate ? '素材内容与路径相同' : '素材已更新');
  })(
    field('显示名称', name),
    field('交付路径', path),
    field('替换文件（可选）', file),
    field('变更说明', note)
  );
}
