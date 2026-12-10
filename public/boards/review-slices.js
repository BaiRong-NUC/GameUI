import { apiUrl, el, field, image, input, link, select } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';

export function reviewSlices(row, board, slices, canDownload, overlay, position) {
  const panel = el('section', null, 'review-slices');
  panel.append(el('h3', '切图'));
  if (!slices.length) {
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
  const format = select(
    [
      ['png', 'PNG'],
      ['webp', 'WebP']
    ],
    'png'
  );
  const platform = select(
    [
      ['ios', 'iOS'],
      ['android', 'Android'],
      ['web', 'Web']
    ],
    board.designScale?.platform || 'web'
  );
  const compression = select([
    ['standard', '标准无损'],
    ['small', '高压缩无损']
  ]);
  const sizes = el('div', null, 'review-scales');
  const download = link('下载', '', 'button review-primary');
  const options = el('details');
  options.open = true;
  options.append(
    el('summary', '下载配置'),
    field('图片格式', format),
    field('切图使用平台', platform),
    sizes,
    field('图片压缩', compression)
  );
  if (canDownload) panel.append(options, download);
  else panel.append(el('p', '当前角色可预览切图', 'muted'));
  function refresh() {
    all.checked = selected.size === slices.length;
    all.indeterminate = selected.size > 0 && !all.checked;
    summary.textContent = `已选 ${selected.size} 个切图`;
    for (const [id, { check, box }] of boxes) {
      check.checked = selected.has(id);
      box.classList.toggle('unchecked', !check.checked);
    }
    const scales = [...sizes.querySelectorAll('input:checked')].map((n) => n.value);
    download.textContent = `下载 ${selected.size} 个切图`;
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
          compression: compression.value,
          scales: scales.join(',')
        })
    );
  }
  for (const slice of slices) {
    const box = el('i', null, 'review-slice-box');
    position(box, slice);
    box.append(el('b', slice.name));
    overlay.append(box);
    const choice = el('label'),
      check = input('slice', 'checkbox');
    choice.append(
      check,
      image(assetUrl(row.id, slice.id) + '?thumb=1', ''),
      el('span', slice.name),
      el('small', `${slice.width} × ${slice.height} px`)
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
        : (platform.value === 'ios' ? [1, 2, 3] : [1, 2]).map((n) => [n, `@${n}x`]);
    for (const [ratio, name] of variants) {
      const l = el('label'),
        c = input('scale', 'checkbox');
      c.value = ratio;
      c.checked = ratio === 1;
      c.onchange = refresh;
      l.append(c, el('span', name));
      sizes.append(l);
    }
    refresh();
  }
  platform.onchange = setSizes;
  format.onchange = compression.onchange = refresh;
  setSizes();
  return panel;
}
