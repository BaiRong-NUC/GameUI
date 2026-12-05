import { api, el, notice, link, input, field, select, modal, close, form } from '../shared/ui.js';
import { reviewImportScope } from './import-scope.js';
import { filePicker } from './file-picker.js';
import { zipSync } from '../vendor/fflate.js';

export function importDelivery(
  project,
  doc,
  onDone,
  base = doc?.releases[0],
  { groups = [], editDraft = false } = {}
) {
  const body = modal(
    editDraft ? `编辑 V${base.number} 草稿` : doc ? '为此文件导入新版' : '新增设计文件'
  );
  const latest = doc?.releases[0];
  const mode = select([
    ['zip', 'ZIP 压缩包'],
    ['folder', '导出文件夹'],
    ['image', '独立设计稿或图片（PSD / PSB / PNG / JPEG / WebP）']
  ]);
  const archive = input('archive', 'file'),
    source = input('source', 'file'),
    note = input('note', 'text', editDraft ? base.note : '');
  archive.accept = '.zip';
  archive.required = !editDraft;
  source.accept = '.psd,.psb,.png,.jpg,.jpeg,.webp';
  const archiveField = filePicker(archive, 'zip'),
    sourceField = filePicker(source, 'source');
  note.required = true;
  note.maxLength = 1000;
  mode.onchange = () => {
    archive.value = '';
    archive.toggleAttribute('webkitdirectory', mode.value === 'folder');
    archive.multiple = mode.value === 'folder';
    archive.accept = mode.value === 'zip' ? '.zip' : mode.value === 'image' ? source.accept : '';
    sourceField.label.hidden = mode.value === 'image';
    archiveField.setKind(mode.value);
    body.querySelector('button[type=submit]').textContent = editDraft
      ? `保存 V${base.number} 草稿`
      : latest && mode.value !== 'image'
        ? '检查导入范围'
        : '导入为草稿';
  };
  const context = el('div', null, 'import-context');
  context.append(
    el(
      'strong',
      doc
        ? `${project.name} / ${doc.name} · ${base ? '交付 V' + base.number : '暂无交付版本'}`
        : `目标项目 · ${project.name}`
    ),
    link('下载 Photoshop 导出脚本', '/photoshop/GameUI-Export.jsx', 'text-link')
  );
  body.append(
    context,
    el(
      'p',
      editDraft
        ? `可直接修改版本说明，或上传改好的设计稿。保存到 V${base.number} 后可继续检查，再确认交付。`
        : latest
          ? `基于${latest.id === base.id ? '当前最新版' : '历史版本'} V${base.number}。导入交付包前先核对画板和切图的移除清单。旧包需自行选择更新范围。`
          : '可直接选择 PSD 或 PSB，识别画板以及 -h-、-s- 标记的切图，也可导入 Photoshop 导出的交付包。',
      'muted'
    )
  );
  const groupFields = [];
  const group = select([
    ['', '未分组'],
    ...groups.map((g) => [g.id, g.path]),
    ['new', '＋ 新建分组']
  ]);
  const name = input('groupName');
  if (!doc) {
    const nameField = field('新分组名称', name);
    name.maxLength = 120;
    group.onchange = () => {
      name.required = group.value === 'new';
      name.disabled = nameField.hidden = !name.required;
      if (name.required) name.focus();
    };
    group.onchange();
    groupFields.push(field('所属分组', group), nameField);
  }
  async function saved(result) {
    close();
    await onDone(result);
    if (result.warnings?.length) {
      const report = modal('导入提示');
      result.warnings.forEach((w) => report.append(el('p', w)));
    } else notice(result.duplicate ? '内容相同，已定位现有版本' : '草稿已保存');
  }
  form(body, latest ? '检查导入范围' : '导入为草稿', async (values) => {
    const data = new FormData();
    const url = `/projects/${project.id}/import`;
    data.set('note', values.get('note'));
    if (doc) {
      data.set('doc', doc.id);
      data.set('base', base?.id ?? 0);
      data.set('head', latest?.id ?? 0);
      data.set('revision', base?.revision ?? 0);
    }
    if (editDraft) {
      data.set('editDraft', '1');
      if (!archive.files.length) {
        if (mode.value !== 'image' && source.files.length) throw Error('请同时选择对应的交付包');
        return saved(await api(url, data));
      }
    }
    if (!doc && group.value === 'new') data.set('groupName', name.value);
    else if (!doc && group.value) data.set('groupId', group.value);
    const format = mode.value;
    if (format === 'folder') {
      const entries = Object.create(null);
      for (const f of archive.files)
        entries[f.webkitRelativePath] = new Uint8Array(await f.arrayBuffer());
      data.append('archive', new Blob([zipSync(entries, { level: 0 })]), 'delivery.zip');
    } else if (format === 'image') {
      data.set('format', 'image');
      data.append('source', archive.files[0]);
    } else data.append('archive', archive.files[0]);
    if (format !== 'image' && source.files[0]) data.append('source', source.files[0]);
    if (latest && format !== 'image') {
      data.set('intent', 'review');
      const { review } = await api(url, data);
      if (!mode.closest('dialog[open]')) return;
      reviewImportScope(review, doc.name, async (scope, token) => {
        data.delete('intent');
        data.set('scope', scope);
        data.set('reviewToken', token);
        await saved(await api(url, data));
      });
    } else await saved(await api(url, data));
  })(
    ...groupFields,
    field('交付格式', mode),
    archiveField.label,
    sourceField.label,
    field('版本说明', note)
  );
  if (editDraft) {
    if (
      base.items.some(
        (i) =>
          (i.kind === 'board' && i.key === 'image') ||
          (i.kind === 'source' && i.hasPreview && /\.ps[db]$/i.test(i.name))
      )
    )
      mode.value = 'image';
    mode.onchange();
  }
}
