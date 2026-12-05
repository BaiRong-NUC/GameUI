import { api, el, notice, input, field, modal, close, form } from '../shared/ui.js';
import { filePicker } from '../imports/file-picker.js';

export function updateAsset(doc, row, item, onDone) {
  const body = modal('更新此切图'),
    name = input('name', 'text', item.name),
    path = input('path', 'text', item.path),
    file = input('file', 'file'),
    note = input('note');
  body.append(
    el('strong', `${doc.name} / 交付 V${row.number} / ${item.name} · 素材 V${item.number}`),
    el('p', item.path, 'mono')
  );
  file.accept = '.png';
  note.required = true;
  name.required = true;
  path.required = true;
  form(body, '保存为草稿', async (values) => {
    values.set('base', row.id);
    values.set('revision', row.revision);
    values.set('head', doc.releases[0].id);
    if (!file.files.length) values.delete('file');
    const r = await api(`/documents/${doc.id}/assets/${item.id}`, values);
    close();
    await onDone(r);
    notice(r.duplicate ? '素材与底本相同' : `已创建交付草稿 V${r.number}`);
  })(
    field('显示名称', name),
    field('交付路径', path),
    filePicker(file, 'replacePng').label,
    field('变更说明', note)
  );
}
