import { apiUrl, button, el, field, image, input, link, select } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';
import { canDownloadSlices } from '../shared/delivery-slices.js';
import { layerIcon } from './layer-icons.js';

function sliceExport(row, selected, slice) {
  const sourceFactor =
    slice?.designScale?.factor ||
    (slice &&
      row.items.find((b) => b.kind === 'board' && b.key === slice.board)?.designScale?.factor) ||
    1;
  const format = select(
    [
      ['png', 'PNG'],
      ['jpg', 'JPG'],
      ['webp', 'WebP'],
      ['avif', 'AVIF'],
      ['svg', 'SVG'],
      ['pdf', 'PDF']
    ],
    'png'
  );
  const platform = select(
    [
      ['ios', 'iOS'],
      ['android', 'Android'],
      ['web', 'Web']
    ],
    localStorage.getItem('gameui.slice.platform') || 'ios'
  );
  const pngCompression = select([
    ['none', '不压缩'],
    ['low', '低画质'],
    ['normal', '普通画质'],
    ['high', '高画质']
  ]);
  const webpCompression = select([
    ['standard', '标准无损'],
    ['small', '高压缩无损']
  ]);
  const sizes = el('div', null, 'review-scales');
  const download = link('下载', '', 'button review-primary');
  const settings = el('div', null, 'review-export-settings');
  const compressionField = field('PNG 图片压缩', pngCompression);
  settings.append(
    field('下载切图样式', format),
    field('切图使用平台', platform),
    sizes,
    compressionField
  );
  function refresh() {
    const scales = [...sizes.querySelectorAll('input:checked')].map((n) => n.value);
    download.textContent = slice ? '下载切图' : `下载 ${selected.size} 个切图`;
    if (!selected.size || !scales.length) {
      download.removeAttribute('href');
      download.setAttribute('aria-disabled', 'true');
      return;
    }
    download.removeAttribute('aria-disabled');
    download.href = apiUrl(
      `/releases/${row.id}/slices.zip?` +
        new URLSearchParams({
          ids: [...selected].join(','),
          format: format.value,
          platform: platform.value,
          ...(!compressionField.hidden && { compression: compressionField.control.value }),
          scales: scales.join(',')
        })
    );
  }
  function setSizes() {
    sizes.replaceChildren();
    const variants =
      platform.value === 'android'
        ? [
            [1, 'mdpi'],
            [1.5, 'hdpi'],
            [2, 'xhdpi'],
            [3, 'xxhdpi'],
            [4, 'xxxhdpi']
          ]
        : platform.value === 'ios'
          ? [
              [1, '标准点 @1x'],
              [2, '视网膜 @2x'],
              [3, '高清视网膜 @3x']
            ]
          : [
              [1, '@1x'],
              [2, '@2x']
            ];
    for (const [ratio, name] of variants) {
      const l = el('label'),
        c = input('scale', 'checkbox');
      c.value = ratio;
      c.checked = ratio === 1 || platform.value === 'ios';
      c.onchange = refresh;
      l.append(c, el('span', name));
      if (slice) {
        const dimensions = [slice.width, slice.height].map((n) =>
          Math.max(1, Math.round((n * ratio) / sourceFactor))
        );
        l.append(el('small', dimensions.join('px × ') + 'px'));
      }
      sizes.append(l);
    }
    refresh();
  }
  platform.onchange = () => {
    localStorage.setItem('gameui.slice.platform', platform.value);
    setSizes();
  };
  format.onchange = () => {
    compressionField.hidden = !['png', 'webp'].includes(format.value);
    if (!compressionField.hidden) {
      const png = format.value === 'png';
      compressionField.replaceChildren(
        png ? 'PNG 图片压缩' : 'WebP 图片压缩',
        png ? pngCompression : webpCompression
      );
    }
    refresh();
  };
  compressionField.onchange = refresh;
  setSizes();
  return { settings, download, refresh };
}

function previewNotice(permissions, row) {
  const hint = el('p', null, 'review-slice-access');
  let message = '访客仅可预览切图。';
  if (!row.confirmed) {
    message = permissions.includes('slice')
      ? '因为此版本未发布，暂时只能预览切图。发布后可下载。'
      : '因为此版本未发布，当前显示草稿预览。访客仅可预览切图。';
  }
  hint.append(layerIcon('eye'), el('span', message));
  return hint;
}

export function reviewSliceProperties(row, slice, permissions, showAll) {
  const panel = el('section', null, 'review-slices review-single-slice');
  const name = el('dl', null, 'review-slice-name');
  name.append(el('dt', '切图名称'), el('dd', slice.name));
  const preview = image(assetUrl(row.id, slice.id), `${slice.name} 切图预览`);
  preview.className = 'review-slice-preview';
  preview.width = slice.width;
  preview.height = slice.height;
  panel.append(el('h3', '切图'), name, preview);
  if (canDownloadSlices(permissions, row)) {
    const { settings, download } = sliceExport(row, new Set([slice.id]), slice);
    panel.append(settings, download);
  } else panel.append(previewNotice(permissions, row));
  panel.append(button('查看所有切图', showAll, 'review-slice-all'));
  return panel;
}

export function reviewSlices(row, slices, permissions, overlay, position, missing = []) {
  const panel = el('section', null, 'review-slices');
  if (missing.length) {
    const details = el('details', null, 'review-missing-slices');
    const names = el('ul');
    for (const layer of missing) names.append(el('li', layer.name));
    details.append(
      el('summary', `此历史版本有 ${missing.length} 个标记缺少独立切图`),
      names,
      el('p', '重新交付原 PSD 或 PSB 可按标记生成切图。')
    );
    panel.append(details);
  }
  if (!slices.length) {
    if (missing.length) return panel;
    const empty = el('div', null, 'review-slice-empty');
    empty.append(
      el('strong', '当前画板没有切图'),
      el('p', '在 Photoshop 中选择图层，使用「紧贴切图」或「框选切图」标记后重新上传画板。')
    );
    panel.append(empty);
    return panel;
  }
  const selected = new Set(slices.map((s) => s.id));
  const all = input('all', 'checkbox'),
    summary = el('output'),
    list = el('div', null, 'review-slice-list');
  const head = el('label');
  head.append(all, el('span', '全选'), summary);
  panel.append(head, list);
  const boxes = new Map();
  const exporter = canDownloadSlices(permissions, row) ? sliceExport(row, selected) : null;
  if (exporter) {
    const options = el('details');
    options.open = true;
    options.append(el('summary', '下载配置'), exporter.settings);
    panel.append(options, exporter.download);
  } else panel.append(previewNotice(permissions, row));
  function refresh() {
    all.checked = selected.size === slices.length;
    all.indeterminate = selected.size > 0 && !all.checked;
    summary.textContent = `已选 ${selected.size} 个切图`;
    for (const [id, { check, box }] of boxes) {
      check.checked = selected.has(id);
      box.classList.toggle('unchecked', !check.checked);
    }
    exporter?.refresh();
  }
  for (const slice of [...slices].sort((a, b) =>
    a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
  )) {
    const box = el('i', null, 'review-slice-box');
    position(box, slice);
    box.append(el('b', slice.name));
    overlay.append(box);
    const choice = el('label'),
      check = input('slice', 'checkbox');
    choice.title = slice.name;
    choice.append(
      check,
      image(assetUrl(row.id, slice.id) + '?thumb=1', ''),
      el('span', slice.name),
      el('small', `${slice.width}px × ${slice.height}px`)
    );
    choice.querySelector('img').loading = 'lazy';
    list.append(choice);
    boxes.set(slice.id, { check, box });
    check.onchange = () => {
      if (check.checked) selected.add(slice.id);
      else selected.delete(slice.id);
      refresh();
    };
    box.onclick = () => check.click();
  }
  all.onchange = () => {
    selected.clear();
    if (all.checked) for (const s of slices) selected.add(s.id);
    refresh();
  };
  refresh();
  return panel;
}
