import { el, button, image, assetUrl, api, kindName, time, modal, link, select } from './ui.js';
import { updateAsset } from './actions.js';

export function assetView(parent, row, doc, permissions, reload) {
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
    top.append(el('span', status, 'delta ' + (status === '沿用' ? 'retained' : 'changed')));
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
    if (permissions.includes('upload') && row.id === doc.releases[0].id)
      tools.append(button('更新此' + kindName[i.kind], () => updateAsset(doc, row, i, reload)));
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
      el('strong', 'V' + v.number + ' · ' + v.author),
      el('small', time(v.created)),
      el('p', v.note),
      el('p', v.path, 'mono')
    );
    if (permissions.includes(i.kind === 'slice' ? 'slice' : 'source'))
      line.append(link('下载此版本', assetUrl(v.release, i.id, 'file')));
    body.append(line);
  }
}
export function summary(parent, row) {
  const block = el('section', null, 'summary');
  block.append(el('h3', '相对上次确认交付'));
  for (const [key, title] of [
    ['added', '新增'],
    ['changed', '修改'],
    ['removed', '移除']
  ]) {
    const d = el('details');
    d.append(el('summary', `${title} ${row.summary[key].length} 项`));
    for (const i of row.summary[key])
      d.append(el('p', `${kindName[i.kind]} · ${i.name}　${i.path}`));
    block.append(d);
  }
  parent.append(block);
}
export async function compare(parent, doc, row) {
  const controls = el('div', null, 'compare-controls'),
    preview = el('div', null, 'compare-grid'),
    details = el('div', null, 'compare-note');
  parent.append(controls, preview, details);
  const versions = doc.releases.map((r) => [r.id, 'V' + r.number + ' · ' + r.note]);
  if (versions.length < 2) {
    preview.append(el('p', '导入第二个版本后，即可按素材并排查看变化。', 'empty'));
    return;
  }
  const index = doc.releases.findIndex((v) => v.id === row.id),
    a = select(versions, doc.releases[index + 1]?.id ?? doc.releases[index - 1].id),
    b = select(versions, row.id),
    asset = select([]);
  a.setAttribute('aria-label', '左侧版本');
  b.setAttribute('aria-label', '右侧版本');
  asset.setAttribute('aria-label', '对比素材');
  controls.append(el('span', '从'), a, el('span', '到'), b, asset);
  let left,
    right,
    epoch = 0;
  async function load() {
    const stamp = ++epoch;
    const pair = await Promise.all([api('/releases/' + a.value), api('/releases/' + b.value)]);
    if (stamp !== epoch) return;
    [left, right] = pair;
    const previous = asset.value;
    const pool = new Map([...left.items, ...right.items].map((i) => [i.id, i]));
    const changes = (i) =>
      JSON.stringify(left.items.find((x) => x.id === i.id)) !==
      JSON.stringify(right.items.find((x) => x.id === i.id));
    const sorted = [...pool.values()].sort((x, y) => Number(changes(y)) - Number(changes(x)));
    asset.replaceChildren();
    for (const i of sorted) {
      const option = el(
        'option',
        (changes(i) ? '有变更 · ' : '') + kindName[i.kind] + ' · ' + i.name + ' #' + i.key
      );
      option.value = i.id;
      asset.append(option);
    }
    if ([...asset.options].some((o) => o.value === previous)) asset.value = previous;
    paint();
  }
  function paint() {
    preview.replaceChildren();
    details.replaceChildren();
    for (const r of [left, right]) {
      const i = r.items.find((i) => i.id === Number(asset.value)),
        p = el('article', null, 'compare-card'),
        frame = el('div', null, 'compare-preview');
      if (i && (i.kind !== 'source' || i.hasPreview))
        frame.append(image(assetUrl(r.id, i.id), i.name));
      else frame.append(el('p', i ? '源稿通过关联画板预览' : '此版本没有该素材'));
      p.append(
        frame,
        el('h3', `交付 V${r.number} · ` + (i ? i.name : '缺失')),
        el('p', i ? `素材 V${i.number} · ${i.path}` : '—', 'mono'),
        el('p', `${r.authorName} · ${time(r.created)} · ${r.note}`, 'muted')
      );
      preview.append(p);
    }
  }
  a.onchange = b.onchange = () =>
    load().catch((e) => {
      details.textContent = e.message;
    });
  asset.onchange = paint;
  await load();
}
