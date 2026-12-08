import {
  api,
  appUrl,
  el,
  notice,
  button,
  link,
  input,
  field,
  select,
  modal,
  close,
  form
} from '../shared/ui.js';
import { reviewImportScope } from './import-scope.js';
import { filePicker } from './file-picker.js';
import { prepareSource } from './source-reuse.js';
import { refreshJobs, rememberJob } from './job-status.js';
import { zipSync } from '../vendor/fflate.js';

function uploadDesign(ticket, data, report, reuse) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', appUrl(`/transfer/${ticket.id}/upload`));
    request.setRequestHeader('X-Upload-Ticket', ticket.token);
    request.responseType = 'json';
    request.upload.onprogress = (event) => {
      if (event.lengthComputable)
        report(`${reuse || '正在上传'} ${Math.floor((event.loaded / event.total) * 100)}%`);
    };
    request.upload.onload = () => report(`${reuse || '上传完成'}，正在处理草稿…`);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300 && request.response?.job)
        resolve(request.response);
      else reject(Error(request.response?.error || `导入失败（HTTP ${request.status}）`));
    };
    request.onerror = () => reject(Error('连接中断，请刷新项目查看草稿是否已保存。'));
    report(reuse || '正在上传 0%');
    request.send(data);
  });
}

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
  const packageFormat = select([
    ['zip', 'ZIP 压缩包'],
    ['folder', '导出文件夹']
  ]);
  const packageField = field('交付格式', packageFormat);
  const native = el('div', null, 'native-import');
  const pluginDownload = el('div', null, 'photoshop-downloads');
  pluginDownload.append(
    link('下载 Photoshop 插件', appUrl('/photoshop/GameUI-Delivery.ccx'), 'text-link'),
    el('small', 'Photoshop 24.4 或更高版本。双击安装，在「插件 → GameUI 交付」导出 ZIP。', 'muted')
  );
  const types = el('div', null, 'delivery-types');
  types.setAttribute('role', 'group');
  types.setAttribute('aria-label', '导入方式');
  const design = button('设计稿或图片', () => chooseFormat('image'));
  const pack = button('Photoshop 交付包', () => chooseFormat(packageFormat.value));
  types.append(design, pack);
  let format;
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
  function chooseFormat(next) {
    if (format === next) return;
    format = next;
    const standalone = format === 'image';
    archive.value = '';
    archive.toggleAttribute('webkitdirectory', format === 'folder');
    archive.multiple = format === 'folder';
    archive.accept = standalone ? source.accept : format === 'zip' ? '.zip' : '';
    packageField.hidden = sourceField.label.hidden = pluginDownload.hidden = standalone;
    native.hidden = !standalone;
    design.setAttribute('aria-pressed', String(standalone));
    pack.setAttribute('aria-pressed', String(!standalone));
    archiveField.setKind(format);
    submit.textContent = editDraft
      ? `保存 V${base.number} 草稿`
      : latest && !standalone
        ? '检查导入范围'
        : '导入为草稿';
  }
  packageFormat.onchange = () => chooseFormat(packageFormat.value);
  const context = el('div', null, 'import-context');
  context.append(
    el('strong', doc ? `${project.name} / ${doc.name}` : `目标项目 · ${project.name}`),
    pluginDownload
  );
  const fields = el('section', null, 'delivery-fields');
  fields.append(context);
  if (editDraft) fields.append(el('small', '可仅修改版本说明，或选择文件替换草稿。', 'muted'));
  else if (base)
    fields.append(
      el(
        'small',
        `基于${base.id === latest.id ? '当前最新版' : '历史版本'} V${base.number}`,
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
    notice(result.duplicate ? '内容相同，已定位现有版本' : '草稿已保存');
  }
  function importOptions(values) {
    const data = new FormData();
    data.set('note', values.get('note'));
    if (doc) {
      data.set('doc', doc.id);
      data.set('base', base?.id ?? 0);
      data.set('head', latest?.id ?? 0);
      data.set('revision', base?.revision ?? 0);
    }
    if (editDraft) {
      data.set('editDraft', '1');
    }
    if (!doc && group.value === 'new') data.set('groupName', name.value);
    else if (!doc && group.value) data.set('groupId', group.value);
    return data;
  }
  const url = `/projects/${project.id}/import`;
  async function createJob(data, name) {
    const ticket = await api(url + '/jobs', { ...Object.fromEntries(data), name });
    rememberJob(ticket.id);
    return ticket;
  }
  native.append(
    button('后台上传…', async () => {
      if (!note.reportValidity() || (!doc && group.value === 'new' && !name.reportValidity()))
        return;
      const ticket = await createJob(importOptions(new FormData(formNode)), doc?.name);
      const transfer = new URL(appUrl(`/transfer/${ticket.id}/`), location.origin);
      location.href = `gameui-upload://open/?url=${encodeURIComponent(transfer.href)}&token=${ticket.token}`;
      close();
      refreshJobs();
    }),
    link('安装 Windows 上传助手', appUrl('/tools/GameUI-Uploader.exe'), 'text-link'),
    el('small', '网页上传期间请保持浏览器打开。需要关闭浏览器时，请用助手选文件。')
  );
  form(body, latest ? '检查导入范围' : '导入为草稿', async (values) => {
    const data = importOptions(values);
    if (editDraft && !archive.files.length) {
      if (format !== 'image' && source.files.length) throw Error('请同时选择对应的交付包');
      return saved(await api(url, data));
    }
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
      if (!types.closest('dialog[open]')) return;
      reviewImportScope(review, doc.name, async (scope, token) => {
        data.delete('intent');
        data.set('scope', scope);
        data.set('reviewToken', token);
        await saved(await api(url, data));
      });
    } else if (format === 'image') {
      const originalLabel = submit.textContent;
      const started = Date.now();
      let phase = '';
      const showStatus = () => {
        status.textContent = `${phase} · ${Math.floor((Date.now() - started) / 1000)} 秒`;
      };
      submit.textContent = '导入中…';
      dismiss.textContent = '关闭';
      fields.inert = true;
      const timer = setInterval(showStatus, 1000);
      try {
        const report = (message) => {
          phase = message;
          showStatus();
        };
        const reuse = await prepareSource(url, data, archive.files[0], report);
        const ticket = await createJob(importOptions(values), archive.files[0].name);
        refreshJobs();
        await uploadDesign(ticket, data, report, reuse);
        if (fields.closest('dialog[open]')) close();
        notice('文件已接收，正在后台解析');
        refreshJobs();
      } finally {
        clearInterval(timer);
        fields.inert = false;
        dismiss.textContent = '取消';
        status.textContent = '';
        submit.textContent = originalLabel;
      }
    } else await saved(await api(url, data));
  })(fields);
  fields.append(
    types,
    packageField,
    archiveField.label,
    sourceField.label,
    ...groupFields,
    field('版本说明', note),
    native
  );
  const formNode = fields.closest('form');
  formNode.className = 'delivery-import';
  const submit = formNode.querySelector('button[type=submit]');
  fields.append(formNode.querySelector('.error'));
  const footer = el('footer', null, 'delivery-footer');
  const status = el('small', '', 'import-status');
  status.setAttribute('role', 'status');
  const dismiss = button('取消', close);
  footer.append(status, dismiss, submit);
  formNode.append(footer);
  const packageDraft =
    editDraft &&
    !base.items.some(
      (i) =>
        (i.kind === 'board' && i.key === 'image') ||
        (i.kind === 'source' && i.hasPreview && /\.ps[db]$/i.test(i.name))
    );
  chooseFormat(packageDraft ? 'zip' : 'image');
}
