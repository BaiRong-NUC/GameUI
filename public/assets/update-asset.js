import { api, el, notice, input, field, modal, close, form } from '../shared/ui.js';
import { kindName } from './asset-info.js';
import { filePicker } from '../imports/file-picker.js';

export function updateAsset(doc, row, item, onDone) {
  const source = item.kind === 'source';
  const body = modal(source ? '编辑源稿附件' : '更新此' + kindName[item.kind]),
    name = input('name', 'text', item.name),
    path = input('path', 'text', item.path),
    file = input('file', 'file'),
    note = input('note');
  body.append(
    el('strong', `${doc.name} / 交付 V${row.number} / ${item.name} · 素材 V${item.number}`),
    el('p', item.path, 'mono')
  );
  if (source)
    body.append(
      el(
        'p',
        `可改名、调整交付路径或替换源稿。保存后基于 V${row.number} 创建交付草稿，画板和切图沿用底本。要同步更新设计画面，请从文件顶部导入新版。`,
        'muted'
      )
    );
  file.accept = item.kind === 'source' ? '.psd,.psb,.png,.jpg,.jpeg,.webp' : '.png';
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
    filePicker(file, source ? 'replaceSource' : 'replacePng').label,
    field('变更说明', note)
  );
}
