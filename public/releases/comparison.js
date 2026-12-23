import { api, el, button, select, image, notice } from '../shared/ui.js';
import { assetUrl, kindName, archiveBoard, archivePreview } from '../assets/asset-info.js';
import { assetDownloadPath } from '../shared/delivery-slices.js';

const labels = { all: '全部变化', added: '新增', changed: '修改', removed: '删除' };
function badge(status) {
  const tag = el('small', labels[status], 'change-badge');
  tag.dataset.change = status;
  return tag;
}
function pairs(before, after, key) {
  const old = new Map(before.map((item) => [item[key], item]));
  const next = new Map(after.map((item) => [item[key], item]));
  return [...new Set([...next.keys(), ...old.keys()])].map((id) => ({
    before: old.get(id),
    after: next.get(id)
  }));
}
function properties(a, b) {
  if (!a || !b) return [];
  return Object.entries({
    name: '名称',
    text: '文字',
    color: '颜色',
    font: '字体',
    fontSize: '字号',
    adjustment: '调整层',
    clipBaseId: '剪贴基底 ID',
    blendMode: '混合模式',
    pixelMask: '像素蒙版',
    vectorMask: '矢量蒙版',
    effects: '图层效果',
    x: 'X',
    y: 'Y',
    width: '宽',
    height: '高',
    path: '路径'
  }).filter(([key]) => a[key] !== b[key]);
}
function value(key, val) {
  const node = el('span', val ?? '—');
  if (key === 'color' && /^#[0-9a-f]{6}$/i.test(val)) {
    const swatch = el('i', null, 'diff-swatch');
    swatch.style.backgroundColor = val;
    swatch.title = val;
    swatch.setAttribute('role', 'img');
    swatch.setAttribute('aria-label', val);
    node.replaceChildren(swatch);
  }
  return node;
}
function propertyRows(a, b, fields) {
  const list = el('div', null, 'diff-properties');
  for (const [key, label] of fields) {
    const line = el('div');
    line.append(
      el('small', label),
      value(key, a[key]),
      el('span', '→', 'muted'),
      value(key, b[key])
    );
    list.append(line);
  }
  return list;
}
function previews(oldRelease, release, pair, markers = []) {
  const grid = el('div', null, 'diff-pair');
  for (const [side, version] of [
    ['before', oldRelease],
    ['after', release]
  ]) {
    const item = pair[side],
      card = el('section'),
      frame = el('div', null, 'compare-preview diff-frame');
    card.append(
      el(
        'h4',
        `${version ? `V${version.number} · ` : ''}${side === 'before' ? '变更前' : '变更后'}`
      ),
      frame
    );
    if (item?.kind === 'archive') archivePreview(frame, version.id, archiveBoard(version, item));
    else if (item && (item.kind !== 'source' || item.hasPreview)) {
      const wrap = el('div', null, 'diff-picture');
      const img = image(assetUrl(version.id, item.id), item.name);
      img.loading = 'lazy';
      wrap.append(img);
      // The image and overlays share one box so the coordinates survive resizing.
      if (item.width && item.height) {
        const maxWidth = Math.max(pair.before?.width || 0, pair.after?.width || 0);
        const maxHeight = Math.max(pair.before?.height || 0, pair.after?.height || 0);
        wrap.style.width = `min(${(100 * item.width) / maxWidth}%, ${(100 * item.width) / maxHeight}cqh)`;
        wrap.style.aspectRatio = `${item.width} / ${item.height}`;
        for (const [index, change] of markers.entries()) {
          const rect = change[side];
          if (!rect) continue;
          const mark = el('span', null, 'diff-marker');
          mark.dataset.change = change.status;
          mark.title = `${index + 1} · ${rect.name}`;
          mark.append(el('b', String(index + 1)));
          Object.assign(mark.style, {
            left: `${(100 * rect.x) / item.width}%`,
            top: `${(100 * rect.y) / item.height}%`,
            width: `${(100 * rect.width) / item.width}%`,
            height: `${(100 * rect.height) / item.height}%`
          });
          wrap.append(mark);
        }
      }
      frame.append(wrap);
    } else
      frame.append(
        el(
          'small',
          item ? '此源稿没有合成预览' : side === 'before' ? '此前无此素材' : '此版已删除',
          'muted'
        )
      );
    if (item)
      card.append(el('small', `素材 V${item.number} · ${assetDownloadPath(item)}`, 'diff-path'));
    grid.append(card);
  }
  return grid;
}
function statusOf({ before, after }) {
  return !before
    ? 'added'
    : !after
      ? 'removed'
      : JSON.stringify(before) !== JSON.stringify(after)
        ? 'changed'
        : null;
}
export function releaseChanges(before, after) {
  return pairs(before?.items ?? [], after.items, 'id')
    .map((pair) => ({ ...pair, status: statusOf(pair) }))
    .filter((change) => change.status);
}
function drawChanges(list, oldRelease, release, changes, filter) {
  list.replaceChildren();
  const boards = pairs(
    (oldRelease?.items ?? []).filter((i) => i.kind === 'board'),
    release.items.filter((i) => i.kind === 'board'),
    'id'
  );
  const groups = new Map(
    boards.map((board) => [(board.after ?? board.before).key, { board, entries: [] }])
  );
  for (const entry of changes.filter((c) => filter === 'all' || c.status === filter)) {
    const item = entry.after ?? entry.before;
    const key =
      item.kind === 'source' ? null : item.kind === 'board' ? item.key : (item.board ?? null);
    if (!groups.has(key)) groups.set(key, { entries: [] });
    groups.get(key).entries.push(entry);
  }
  for (const [key, { board, entries }] of groups) {
    if (!entries.length) continue;
    const group = el('details', null, 'diff-group'),
      heading = el('summary');
    heading.append(
      el(
        'strong',
        board ? (board.after ?? board.before).name : key === null ? '交付源稿' : `画板 ${key}`
      ),
      el('small', `${entries.length} 项`)
    );
    group.append(heading);
    function expand() {
      if (!group.open || group.childElementCount > 1) return;
      const content = el('div', null, 'diff-content');
      const sliceNumbers = new Map();
      if (board) {
        const markers = [];
        if (
          board.before &&
          board.after &&
          entries.some((e) => (e.after ?? e.before).kind === 'board')
        ) {
          for (const pair of pairs(
            board.before.layers ?? [],
            board.after.layers ?? [],
            'layerId'
          )) {
            const status = statusOf(pair),
              fields = properties(pair.before, pair.after);
            if (status && (status !== 'changed' || fields.length))
              markers.push({ ...pair, status, fields });
          }
        }
        const layers = markers.slice();
        if (board.before && board.after) {
          for (const entry of entries) {
            const item = entry.after ?? entry.before;
            if (item.kind !== 'slice') continue;
            const marker = { status: entry.status };
            for (const side of ['before', 'after']) {
              const slice = entry[side];
              if (
                slice?.board === board[side].key &&
                [slice.x, slice.y, slice.width, slice.height].every(Number.isFinite)
              )
                marker[side] = slice;
            }
            if (marker.before || marker.after) sliceNumbers.set(item.id, markers.push(marker));
          }
        }
        content.append(previews(oldRelease, release, board, markers));
        for (const [index, m] of layers.entries()) {
          const line = el('div', null, 'diff-layer');
          line.append(
            el('strong', `${index + 1} · ${(m.after ?? m.before).name}`),
            badge(m.status)
          );
          if (m.fields.length) line.append(propertyRows(m.before, m.after, m.fields));
          content.append(line);
        }
      }
      for (const e of entries) {
        const item = e.after ?? e.before;
        const isBoard = item.kind === 'board';
        const fields = properties(e.before, e.after);
        const detail = el(isBoard ? 'div' : 'details', null, 'diff-asset');
        const head = el(isBoard ? 'div' : 'summary');
        if (sliceNumbers.has(item.id))
          head.append(el('b', String(sliceNumbers.get(item.id)), 'diff-index'));
        head.append(badge(e.status), el('span', `${kindName[item.kind]} · ${item.name}`));
        detail.append(head);
        if (isBoard && fields.length) detail.append(propertyRows(e.before, e.after, fields));
        if (!isBoard)
          detail.ontoggle = () => {
            if (detail.open && detail.childElementCount === 1)
              detail.append(
                previews(oldRelease, release, e),
                propertyRows(e.before, e.after, fields)
              );
          };
        content.append(detail);
      }
      group.append(content);
    }
    group.ontoggle = expand;
    group.open = !list.childElementCount;
    list.append(group);
    expand();
  }
  if (!list.childElementCount) list.append(el('p', '所选版本之间没有此类变化。', 'empty'));
}
export function compare(parent, doc, row) {
  const heading = el('header', null, 'diff-heading'),
    picker = select(
      [
        ['', '空白起点'],
        ...doc.releases
          .filter((r) => r.id !== row.id)
          .map((r) => [r.id, `V${r.number} · ${r.confirmed ? '已确认' : '草稿'}`])
      ],
      doc.releases.find((r) => r.number === row.parentNumber)?.id ?? ''
    );
  const label = el('label', '对照版本 ');
  picker.setAttribute('aria-label', '对照版本');
  label.append(picker);
  heading.append(el('h2', `V${row.number} 交付变更`), label);
  const results = el('div');
  results.append(el('p', '正在读取版本…', 'muted'));
  parent.append(heading, results);
  let revision = 0,
    displayedBase;
  async function load() {
    const current = ++revision;
    const requestedBase = picker.value;
    if (requestedBase === displayedBase) return;
    try {
      const base = requestedBase ? await api('/releases/' + requestedBase) : null;
      if (revision !== current) return;
      const changes = releaseChanges(base, row);
      const filters = el('div', null, 'diff-filters'),
        list = el('div', null, 'diff-groups');
      function choose(filter) {
        for (const b of filters.children)
          b.setAttribute('aria-pressed', String(b.dataset.change === filter));
        drawChanges(list, base, row, changes, filter);
      }
      for (const [type, name] of Object.entries(labels)) {
        const count =
          type === 'all' ? changes.length : changes.filter((c) => c.status === type).length;
        const b = button(`${name} ${count}`, () => choose(type));
        b.dataset.change = type;
        filters.append(b);
      }
      choose('all');
      await Promise.allSettled(
        [...list.querySelectorAll('img')].map((img) => {
          img.loading = 'eager';
          return img.decode();
        })
      );
      if (revision !== current) return;
      results.replaceChildren(filters, list);
      displayedBase = requestedBase;
    } catch (error) {
      if (revision !== current) return;
      if (displayedBase === undefined) results.replaceChildren(el('p', error.message, 'error'));
      else {
        picker.value = displayedBase;
        if (picker.isConnected) notice(error.message);
      }
    }
  }
  picker.onchange = load;
  return load();
}
