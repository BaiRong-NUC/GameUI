import { el } from '../shared/ui.js';

const formats = {
  zip: ['PS 交付包', '选择 ZIP 压缩包', '也可以将交付包拖到这里'],
  pack: ['普通切图 ZIP', '点击选择或拖入切图 ZIP', '包内可含 PNG、JPEG、WebP，最多 500 张'],
  folder: ['PS 交付包', '选择导出文件夹', '选择包含 manifest.json 的文件夹'],
  image: ['独立设计文件', '选择设计稿或图片', 'PSD、PSB、PNG、JPEG 或 WebP'],
  source: ['关联源稿（可选）', '添加源稿', 'PSD、PSB、PNG、JPEG 或 WebP'],
  replacePng: ['替换文件（可选）', '选择替换图片', '与当前素材尺寸相同的 PNG']
};

export function filePicker(input, kind) {
  const label = el('label', null, 'field'),
    caption = el('span'),
    area = el('span', null, 'import-picker'),
    icon = el('span', null, 'import-file-icon'),
    copy = el('span', null, 'import-file-copy'),
    title = el('strong'),
    hint = el('small');
  icon.setAttribute('aria-hidden', 'true');
  hint.id = `import-${input.name}-hint`;
  input.setAttribute('aria-describedby', hint.id);
  copy.append(title, hint);
  area.append(icon, copy, input);
  label.append(caption, area);

  function render() {
    const [name, prompt, help] = formats[kind];
    const file = input.files[0];
    const folder = kind === 'folder';
    caption.textContent = name;
    input.setAttribute('aria-label', name);
    area.dataset.kind = kind;
    area.classList.toggle('has-file', Boolean(file));
    title.textContent = file
      ? folder
        ? file.webkitRelativePath.split('/')[0]
        : file.name
      : prompt;
    hint.textContent = file
      ? folder
        ? `${input.files.length} 个文件 · 点击更换`
        : '已选择 · 点击更换'
      : help;
  }
  input.addEventListener('change', render);
  render();
  return {
    label,
    setKind(value) {
      kind = value;
      render();
    }
  };
}
