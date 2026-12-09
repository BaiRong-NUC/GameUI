import { signature } from '../identity/signature.js';
import { apiUrl, api, el, button, link, modal, time, image, select } from '../shared/ui.js';
import { assetUrl, standaloneImage } from './asset-info.js';
import { boardPacks } from '../releases/packs.js';

const libraryHidden = (item) => item.libraryHidden ?? !!item.hidden;

function assetCard(row, item, permissions, change, onPick, openSlice, setVisibility) {
  const slice = item.kind === 'slice';
  const card = el('article', null, slice ? 'asset-card' : 'asset-card asset-source');
  const preview = el('div', null, 'asset-preview');
  if (slice || item.hasPreview) {
    const thumbnail = image(assetUrl(row.id, item.id), item.name);
    thumbnail.loading = 'lazy';
    preview.append(thumbnail);
  } else preview.append(el('strong', item.kind === 'archive' ? 'ZIP' : '源稿'));
  const info = el('div', null, 'asset-info');
  const meta = el('div', null, 'asset-meta');
  const badge = el(
    'span',
    { added: '新增', changed: '修改', retained: '沿用' }[change],
    'change-badge'
  );
  badge.dataset.change = change;
  meta.append(el('span', `素材 V${item.number}`), badge);
  if (slice && libraryHidden(item)) meta.append(el('span', '已隐藏', 'asset-hidden-label'));
  if (slice && setVisibility) {
    const label = libraryHidden(item) ? '展示' : '隐藏';
    const toggle = button(
      label,
      async () => {
        toggle.disabled = true;
        try {
          await setVisibility(item);
        } finally {
          toggle.disabled = false;
        }
      },
      'asset-visibility'
    );
    toggle.title = row.confirmed ? `${label}此素材并创建新草稿` : `在素材库${label}此切图`;
    toggle.setAttribute('aria-label', toggle.title);
    meta.append(toggle);
  }
  info.append(el('h3', item.name), meta);
  if (slice)
    info.append(el('small', `${item.width} × ${item.height} px · 图层 #${item.key}`, 'muted'));
  if (item.path !== item.name) info.append(el('small', item.path, 'mono'));
  const tools = el('div', null, 'asset-tools');
  const editable = slice ? item : standaloneImage(row);
  if (editable && openSlice) tools.append(button('编辑切图', () => openSlice(editable)));
  tools.append(button('版本记录', () => history(row, item, permissions)));
  if (permissions.includes(slice ? 'slice' : 'source')) {
    tools.append(link('下载', assetUrl(row.id, item.id, 'file')));
    if (slice) {
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('aria-label', '选取 ' + item.name);
      checkbox.onchange = () => onPick(item.id, checkbox.checked);
      preview.append(checkbox);
    }
  }
  card.append(preview, info, tools);
  return card;
}

export function assetView(parent, row, permissions, versionPicker, openSlice, saved) {
  const changes = new Map();
  for (const type of ['added', 'changed'])
    for (const item of row.summary[type]) changes.set(item.id, type);
  const boards = row.items.filter((item) => item.kind === 'board');
  const slices = row.items.filter((item) => item.kind === 'slice');
  const sources = row.items.filter((item) => ['source', 'archive'].includes(item.kind));
  if (sources.length) {
    const section = el('section', null, 'asset-sources');
    section.append(el('h2', '交付源稿'));
    for (const source of sources)
      section.append(assetCard(row, source, permissions, changes.get(source.id) ?? 'retained'));
    parent.append(section);
  }
  const canExport = permissions.includes('slice');
  const header = el('header', null, 'asset-heading');
  const title = el('div');
  title.append(
    el('h2', '图层切图'),
    el(
      'small',
      `${boards.length} 个画板 · ${slices.length} 张独立切图${slices.some(libraryHidden) ? ` · ${slices.filter(libraryHidden).length} 张已隐藏` : ''}`,
      'muted'
    )
  );
  const controls = el('div', null, 'asset-controls');
  controls.append(versionPicker);
  const filter = select(
    [
      ['shown', '展示中'],
      ['hidden', '已隐藏'],
      ['all', '全部切图'],
      ['changes', '仅新增和修改']
    ],
    'shown'
  );
  filter.setAttribute('aria-label', '切图筛选');
  filter.title = row.comparisonBase ? `与已确认的 V${row.comparisonBase.number} 比较` : '首次交付';
  const filterKey = `gameui.assets.filter.${row.doc}`;
  const remembered = sessionStorage.getItem(filterKey);
  if ([...filter.options].some((option) => option.value === remembered)) filter.value = remembered;
  if (slices.length) controls.append(filter);
  const archive = apiUrl(`/releases/${row.id}/slices.zip`);
  const batch = link('', archive, 'button primary');
  if (canExport) controls.append(batch);
  header.append(title, controls);
  const groups = el('div', null, 'slice-groups');
  parent.append(header, groups);

  const picked = new Set();
  let visible;
  function updateExport() {
    batch.hidden = !visible.length;
    const ids = picked.size ? [...picked] : visible.map((item) => item.id);
    batch.href = archive + (ids.length === slices.length ? '' : '?ids=' + ids.join(','));
    batch.textContent = picked.size
      ? `下载所选 ${picked.size} 张`
      : filter.value === 'changes'
        ? `导出变更切图（${visible.length}）`
        : `下载交付 V${row.number} 切图包`;
  }
  function onPick(id, checked) {
    if (checked) picked.add(id);
    else picked.delete(id);
    updateExport();
  }
  function renderGroups() {
    visible = slices.filter((item) => {
      if (filter.value === 'changes') return changes.has(item.id);
      if (filter.value === 'all') return true;
      return libraryHidden(item) === (filter.value === 'hidden');
    });
    picked.clear();
    groups.replaceChildren();
    updateExport();
    if (!visible.length)
      groups.append(
        el(
          'p',
          slices.length ? '当前筛选下没有切图。' : '此交付未包含独立图层切图。',
          'slice-empty'
        )
      );
    for (const board of boards) {
      const items = visible.filter((item) => item.board === board.key);
      const hasPacks = canExport && board.packs?.length && ['shown', 'all'].includes(filter.value);
      if (!items.length && !hasPacks) continue;
      const section = el('section', null, 'slice-board');
      const heading = el('header', null, 'slice-board-heading');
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
              saved && setVisibility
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
  async function setVisibility(item) {
    const result = await api(`/releases/${row.id}/assets/${item.id}/visibility`, {
      hidden: !libraryHidden(item),
      confirmed: !!row.confirmed,
      revision: row.revision
    });
    if (groups.isConnected) await saved(result);
  }
  filter.onchange = () => {
    sessionStorage.setItem(filterKey, filter.value);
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
    info.append(el('p', v.note), el('p', v.path, 'mono'));
    if (permissions.includes(i.kind === 'slice' ? 'slice' : 'source'))
      info.append(link('下载此版本', assetUrl(v.release, i.id, 'file')));
    const preview = el('div', null, 'asset-preview');
    if (v.hasPreview !== false) {
      const thumbnail = image(assetUrl(v.release, i.id), `${i.name} V${v.number} 预览`);
      thumbnail.loading = 'lazy';
      thumbnail.onerror = () => preview.replaceChildren(el('small', '暂无预览'));
      preview.append(thumbnail);
    } else preview.append(el('small', '暂无预览'));
    line.append(heading, info, preview);
    body.append(line);
  }
}
