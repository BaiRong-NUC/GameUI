import { signature } from '../identity/signature.js';
import { apiUrl, api, el, button, link, modal, time, image, select } from '../shared/ui.js';
import { assetUrl, standaloneImage, archiveBoard, archivePreview } from './asset-info.js';
import { boardPacks } from '../releases/packs.js';
import { assetDownloadPath, canDownloadSlices, deliverySlices } from '../shared/delivery-slices.js';

function assetCard(row, item, permissions, change, onPick, openSlice, picked = false) {
  const slice = item.kind === 'slice';
  const card = el('article', null, slice ? 'asset-card' : 'asset-card asset-source');
  const preview = el('div', null, 'asset-preview');
  if (item.kind === 'archive') archivePreview(preview, row.id, archiveBoard(row, item));
  else if (slice || item.hasPreview) {
    const thumbnail = image(assetUrl(row.id, item.id), item.name);
    thumbnail.loading = 'lazy';
    preview.append(thumbnail);
  } else preview.append(el('strong', '源稿'));
  const info = el('div', null, 'asset-info');
  const meta = el('div', null, 'asset-meta');
  const badge = el(
    'span',
    { added: '新增', changed: '修改', retained: '沿用' }[change],
    'change-badge'
  );
  badge.dataset.change = change;
  meta.append(el('span', `素材 V${item.number}`), badge);
  if (slice && item.hidden) meta.append(el('span', '图层隐藏', 'asset-hidden-label'));
  info.append(el('h3', item.name), meta);
  if (slice)
    info.append(el('small', `${item.width} × ${item.height} px · 图层 #${item.key}`, 'muted'));
  const downloadPath = assetDownloadPath(item);
  if (downloadPath !== item.name) info.append(el('small', downloadPath, 'mono'));
  const tools = el('div', null, 'asset-tools');
  const editable = slice ? item : standaloneImage(row);
  if (editable && openSlice) tools.append(button('编辑切图', () => openSlice(editable)));
  tools.append(button('版本记录', () => history(row, item, permissions)));
  if (
    slice ? !item.hidden && canDownloadSlices(permissions, row) : permissions.includes('source')
  ) {
    tools.append(link('下载', assetUrl(row.id, item.id, 'file')));
    if (slice) {
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.checked = picked;
      checkbox.setAttribute('aria-label', '选取 ' + item.name);
      checkbox.onchange = () => onPick(item.id, checkbox.checked);
      preview.append(checkbox);
    }
  }
  card.append(preview, info, tools);
  return card;
}

export function assetView(parent, row, boards, permissions, versionPicker, openSlice, userId) {
  const changes = new Map();
  for (const type of ['added', 'changed'])
    for (const item of row.summary[type]) changes.set(item.id, type);
  const boardNames = new Map(boards.map((board) => [board.key, board.name]));
  const allSlices = deliverySlices(row.items);
  const slices = allSlices.filter((item) => boardNames.has(item.board));
  const sources = row.items.filter((item) => ['source', 'archive'].includes(item.kind));
  if (sources.length) {
    const section = el('section', null, 'asset-sources');
    section.append(el('h2', '交付源稿'));
    for (const source of sources)
      section.append(assetCard(row, source, permissions, changes.get(source.id) ?? 'retained'));
    parent.append(section);
  }
  const canExport = canDownloadSlices(permissions, row);
  const header = el('header', null, 'asset-heading');
  const title = el('div');
  title.append(
    el('h2', '图层切图'),
    el(
      'small',
      `${boards.length} 个画板 · ${slices.length} 张独立切图${slices.some((i) => i.hidden) ? ` · ${slices.filter((i) => i.hidden).length} 张已隐藏` : ''}`,
      'muted'
    )
  );
  const controls = el('div', null, 'asset-controls');
  const search = el('input');
  search.type = 'search';
  search.placeholder = '搜索切图、画板或图层编号';
  search.setAttribute('aria-label', search.placeholder);
  const searchBox = el('label', null, 'slice-search');
  searchBox.append(search);
  if (slices.length) controls.append(searchBox);
  controls.append(versionPicker);
  const filter = select(
    [
      ['all', '全部切图'],
      ['changes', '仅新增和修改']
    ],
    'all'
  );
  filter.setAttribute('aria-label', '切图筛选');
  filter.title = row.comparisonBase ? `与已确认的 V${row.comparisonBase.number} 比较` : '首次交付';
  if (slices.length) controls.append(filter);
  const archive = apiUrl(`/releases/${row.id}/slices.zip`);
  const batch = link('', archive, 'button primary');
  if (canExport) controls.append(batch);
  header.append(title, controls);
  const groups = el('div', null, 'slice-groups');
  parent.append(header, groups);

  const picked = new Set();
  const searchable = new Map(
    slices.map((item) => [
      item.id,
      [item.name, assetDownloadPath(item), item.path, `#${item.key}`, boardNames.get(item.board)]
        .join(' ')
        .toLowerCase()
    ])
  );
  let query = '';
  let visible;
  function updateExport() {
    const eligible = visible.filter((item) => !item.hidden);
    const ids = picked.size ? [...picked] : eligible.map((item) => item.id);
    batch.hidden = !ids.length;
    const fullArchive =
      filter.value === 'all' && !picked.size && !query && slices.length === allSlices.length;
    batch.href = archive + (fullArchive ? '' : '?ids=' + ids.join(','));
    batch.textContent = picked.size
      ? `下载所选 ${picked.size} 张`
      : query
        ? `下载匹配切图（${ids.length}）`
        : filter.value === 'changes'
          ? `导出变更切图（${ids.length}）`
          : fullArchive
            ? `下载交付 V${row.number} 切图包`
            : `下载可见切图（${ids.length}）`;
  }
  function onPick(id, checked) {
    if (checked) picked.add(id);
    else picked.delete(id);
    updateExport();
  }
  function renderGroups() {
    query = search.value.trim().toLowerCase();
    visible = filter.value === 'changes' ? slices.filter((item) => changes.has(item.id)) : slices;
    if (query) visible = visible.filter((item) => searchable.get(item.id).includes(query));
    groups.replaceChildren();
    updateExport();
    if (!visible.length)
      groups.append(
        el(
          'p',
          query
            ? '未找到匹配的切图，请更换关键词。'
            : slices.length
              ? '当前筛选下没有切图。'
              : '此交付未包含独立图层切图。',
          'slice-empty'
        )
      );
    for (const board of boards) {
      const items = visible.filter((item) => item.board === board.key);
      const hasPacks = !query && canExport && board.packs?.length && filter.value === 'all';
      if (!items.length && !hasPacks) continue;
      const section = el('details', null, 'slice-board');
      const foldKey = `assets:folded:${userId}:${row.id}:${board.partial ? `key-${board.key}` : board.id}`;
      section.open = !!query || !sessionStorage.getItem(foldKey);
      if (!query)
        section.ontoggle = () => {
          if (!section.isConnected) return;
          if (section.open) sessionStorage.removeItem(foldKey);
          else sessionStorage.setItem(foldKey, '1');
        };
      const heading = el('summary', null, 'slice-board-heading');
      heading.append(el('h3', board.name), el('small', `${items.length} 张独立切图`, 'muted'));
      section.append(heading);
      if (items.length) {
        const grid = el('div', null, 'asset-grid');
        for (const item of items)
          grid.append(
            assetCard(
              row,
              item,
              permissions,
              changes.get(item.id) ?? 'retained',
              onPick,
              openSlice,
              picked.has(item.id)
            )
          );
        section.append(grid);
      }
      if (hasPacks) {
        const packs = el('div', null, 'asset-controls');
        packs.append(el('span', '历史切图包', 'muted'));
        boardPacks(packs, row, board, permissions);
        section.append(packs);
      }
      groups.append(section);
    }
  }
  search.oninput = renderGroups;
  filter.onchange = () => {
    picked.clear();
    renderGroups();
  };
  renderGroups();
}
export async function history(row, i, permissions) {
  const rows = await api(`/releases/${row.id}/assets/${i.id}/history`),
    body = modal(i.name + ' · 版本记录');
  for (const v of rows) {
    const line = el('section', null, 'history-line asset-history-row');
    const heading = el('header');
    heading.append(
      el('strong', 'V' + v.number + ' · ' + signature(v.author, v.authorRemoved)),
      el('small', time(v.created))
    );
    const info = el('div');
    info.append(el('p', v.note), el('p', v.downloadPath ?? v.path, 'mono'));
    const downloadRelease =
      i.kind === 'slice' ? v.downloadRelease : permissions.includes('source') && v.release;
    if (downloadRelease) info.append(link('下载此版本', assetUrl(downloadRelease, i.id, 'file')));
    const preview = el('div', null, 'asset-preview');
    if (i.kind === 'archive') archivePreview(preview, v.release, v.cover);
    else if (v.hasPreview !== false) {
      const thumbnail = image(assetUrl(v.release, i.id), `${i.name} V${v.number} 预览`);
      thumbnail.loading = 'lazy';
      thumbnail.onerror = () => preview.replaceChildren(el('small', '暂无预览'));
      preview.append(thumbnail);
    } else preview.append(el('small', '暂无预览'));
    line.append(heading, info, preview);
    body.append(line);
  }
}
