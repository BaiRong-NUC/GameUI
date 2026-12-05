import { signature } from '../identity/signature.js';
import { api, el, button, link, modal, time, image } from '../shared/ui.js';
import { kindName, assetUrl } from './asset-info.js';
import { updateAsset } from './update-asset.js';

export function assetView(parent, row, doc, permissions, reload, canCreate) {
  const items = row.items.filter((i) => i.kind !== 'board'),
    grid = el('div', null, 'asset-grid'),
    picked = new Set(),
    bar = el('div', null, 'asset-tools');
  const batch = link(
    `下载交付 V${row.number} 全部切图`,
    `/api/releases/${row.id}/slices.zip`,
    'button primary'
  );
  if (permissions.includes('slice') && items.some((i) => i.kind === 'slice')) bar.append(batch);
  parent.append(bar, grid);
  for (const i of items) {
    const card = el('article', null, 'asset-card'),
      preview = el('div', null, 'asset-preview');
    if (i.kind === 'slice' || i.hasPreview) preview.append(image(assetUrl(row.id, i.id), i.name));
    else preview.append(el('strong', 'Ps', 'ps-icon'));
    const top = el('div', null, 'asset-meta');
    top.append(el('span', kindName[i.kind]), el('span', '素材 V' + i.number, 'pill'));
    const info = el('div', null, 'asset-info');
    const status = row.summary.added.some((x) => x.id === i.id)
      ? '新增'
      : row.summary.changed.some((x) => x.id === i.id)
        ? '修改'
        : '沿用';
    const badge = el('span', status, 'change-badge');
    badge.dataset.change = status === '新增' ? 'added' : status === '修改' ? 'changed' : 'retained';
    top.append(badge);
    info.append(top, el('h3', i.name), el('p', i.path, 'mono'));
    if (i.kind === 'slice')
      info.append(
        el(
          'small',
          `${row.items.find((b) => b.kind === 'board' && b.key === i.board)?.name} · 图层 #${i.key}`
        )
      );
    const tools = el('div', null, 'asset-tools');
    tools.append(button('版本记录', () => history(row, i, permissions)));
    if (permissions.includes(i.kind === 'slice' ? 'slice' : 'source'))
      tools.append(link('下载', assetUrl(row.id, i.id, 'file')));
    if (canCreate)
      tools.append(
        button(i.kind === 'source' ? '编辑源稿附件' : '更新此' + kindName[i.kind], () =>
          updateAsset(doc, row, i, reload)
        )
      );
    if (i.kind === 'slice' && permissions.includes('slice')) {
      const cb = el('input');
      cb.type = 'checkbox';
      cb.setAttribute('aria-label', '选取 ' + i.name);
      cb.onchange = () => {
        cb.checked ? picked.add(i.id) : picked.delete(i.id);
        batch.href =
          `/api/releases/${row.id}/slices.zip` +
          (picked.size ? '?ids=' + [...picked].join(',') : '');
        batch.textContent = picked.size
          ? `下载所选 ${picked.size} 张`
          : `下载交付 V${row.number} 全部切图`;
      };
      preview.append(cb);
    }
    info.append(tools);
    card.append(preview, info);
    grid.append(card);
  }
}
export async function history(row, i, permissions) {
  const rows = await api(`/releases/${row.id}/assets/${i.id}/history`),
    body = modal(i.name + ' · 版本记录');
  for (const v of rows) {
    const line = el('section', null, 'history-line');
    line.append(
      el('strong', 'V' + v.number + ' · ' + signature(v.author, v.authorRemoved)),
      el('small', time(v.created)),
      el('p', v.note),
      el('p', v.path, 'mono')
    );
    if (permissions.includes(i.kind === 'slice' ? 'slice' : 'source'))
      line.append(link('下载此版本', assetUrl(v.release, i.id, 'file')));
    body.append(line);
  }
}
