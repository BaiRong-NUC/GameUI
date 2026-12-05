import { zipSync } from './vendor/fflate.js';
import { reviewImportScope } from './import-scope.js';
import {
  api,
  el,
  field,
  input,
  select,
  form,
  modal,
  close,
  link,
  notice,
  roleName,
  kindName,
  button
} from './ui.js';

export function newProject(reload) {
  const body = modal('新建项目'),
    name = input('name');
  name.required = true;
  form(body, '创建项目', async (values) => {
    const p = await api('/projects', Object.fromEntries(values));
    close();
    await reload(p.id);
  })(field('项目名称', name));
}
export function invite(pid, projectName) {
  const body = modal('邀请项目成员'),
    role = select(Object.entries(roleName).filter(([k]) => k !== 'owner'));
  role.name = 'role';
  body.append(el('p', '加入项目 · ' + projectName));
  form(
    body,
    '生成邀请链接',
    async (data) => {
      const result = await api(`/projects/${pid}/invites`, Object.fromEntries(data));
      const url = new URL(location.pathname, location.origin);
      url.hash = 'invite=' + result.token;
      showInviteLink(body, url, '将链接发给成员，由本人设置密码。链接可使用一次，七天内有效。');
    },
    '生成中…'
  )(field('项目角色', role));
}
export function showInviteLink(body, url, message) {
  const box = input('url', 'text', url.href);
  box.readOnly = true;
  const feedback = el('p', '', 'muted');
  feedback.setAttribute('role', 'status');
  const copy = button(
    '复制链接',
    async () => {
      try {
        if (navigator.clipboard) await navigator.clipboard.writeText(box.value);
        else {
          box.select();
          if (!document.execCommand('copy')) throw Error();
        }
        copy.textContent = '已复制';
        feedback.textContent = '链接已复制';
      } catch {
        box.focus();
        box.select();
        feedback.textContent = '复制失败，请手动复制已选中的链接。';
      }
    },
    'primary'
  );
  body.replaceChildren(el('p', message), field('邀请链接', box), copy, feedback);
  copy.focus();
}
export function importDelivery(project, doc, onDone) {
  const body = modal(doc ? '为此文件导入新版' : '新增设计文件');
  const latest = doc?.releases[0];
  const mode = select([
    ['zip', 'ZIP 压缩包'],
    ['folder', '导出文件夹'],
    ['image', '独立设计稿或图片（PSD / PSB / PNG / JPEG / WebP）']
  ]);
  const archive = input('archive', 'file'),
    source = input('source', 'file'),
    note = input('note');
  archive.accept = '.zip';
  archive.required = true;
  source.accept = '.psd,.psb,.png,.jpg,.jpeg,.webp';
  const archiveField = field('PS 交付包', archive),
    sourceField = field('关联源稿（可选）', source);
  note.required = true;
  note.maxLength = 1000;
  mode.onchange = () => {
    archive.value = '';
    archive.toggleAttribute('webkitdirectory', mode.value === 'folder');
    archive.multiple = mode.value === 'folder';
    archive.accept = mode.value === 'zip' ? '.zip' : mode.value === 'image' ? source.accept : '';
    sourceField.hidden = mode.value === 'image';
    archiveField.firstChild.textContent = mode.value === 'image' ? '独立设计文件' : 'PS 交付包';
    body.querySelector('button[type=submit]').textContent =
      latest && mode.value !== 'image' ? '检查导入范围' : '导入为草稿';
  };
  body.append(
    el(
      'strong',
      doc
        ? `${project.name} / ${doc.name} · ${latest ? '交付 V' + latest.number : '暂无交付版本'}`
        : `目标项目 · ${project.name}`
    ),
    link('下载 Photoshop 导出脚本', '/photoshop/GameUI-Export.jsx', 'text-link'),
    el(
      'p',
      latest
        ? `基于当前最新版 V${latest.number}。导入交付包前先核对画板和切图的移除清单。旧包需自行选择更新范围。`
        : '在 Photoshop 中运行导出脚本，选择生成的 ZIP 或完整文件夹。',
      'muted'
    )
  );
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
    data.append('note', values.get('note'));
    if (doc) {
      data.append('doc', doc.id);
      data.append('base', latest?.id ?? 0);
    }
    const url = `/projects/${project.id}/import`;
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
  })(field('交付格式', mode), archiveField, sourceField, field('版本说明', note));
}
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
