import { api, el, notice, button, modal, close, image, field } from '../shared/ui.js';
import { assetUrl, sliceBoards } from '../assets/asset-info.js';
import { assetDownloadPath } from '../shared/delivery-slices.js';

function thumbnails(before, after, id) {
  const pair = el('div', null, 'confirm-pair'),
    images = [];
  function scale() {
    // The two images share a scale, including when their canvas dimensions differ.
    const factor = Math.min(
      160 / Math.max(1, ...images.map((i) => i.width)),
      100 / Math.max(1, ...images.map((i) => i.height)),
      1
    );
    for (const i of images) {
      i.node.style.width = i.width * factor + 'px';
      i.node.style.height = i.height * factor + 'px';
    }
  }
  for (const release of [before, after]) {
    const item = release.items.find((i) => i.id === id),
      cell = el('div'),
      frame = el('div', null, 'confirm-frame');
    cell.append(
      el('strong', `交付 V${release.number} · 素材 V${item.number}`),
      frame,
      el('small', `素材 #${item.id}${item.kind === 'slice' ? ' · 图层 #' + item.key : ''}`),
      el('small', assetDownloadPath(item), 'mono')
    );
    if (item.kind === 'source' && !item.hasPreview) frame.textContent = '此源稿没有合成预览';
    else {
      const node = image(assetUrl(release.id, id), item.name);
      node.onload = () => {
        images.push({
          node,
          width: item.width ?? node.naturalWidth,
          height: item.height ?? node.naturalHeight
        });
        scale();
      };
      node.onerror = () => {
        frame.textContent = '预览暂时无法读取';
      };
      frame.append(node);
    }
    pair.append(cell);
  }
  return pair;
}
function reviewChanges(row, before) {
  const review = el('section', null, 'delivery-review');
  const choices = el('div', null, 'delivery-types');
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', '变更类型');
  const list = el('div', null, 'review-list');
  review.append(choices, el('h3', '交付明细'), list);
  const statuses = { added: '新增', changed: '修改', removed: '移除' };
  function render(status) {
    list.replaceChildren();
    for (const choice of choices.children)
      choice.setAttribute('aria-pressed', String(choice.dataset.change === status));
    const release = status === 'removed' ? before : row;
    const ids = new Set(row.summary[status].map((item) => item.id));
    if (!ids.size) {
      list.append(el('p', `本次交付没有${statuses[status]}项。`, 'muted'));
      return;
    }
    function asset(item) {
      const entry = el('div', null, 'review-asset');
      const line = el('div', null, 'review-item');
      if (item.kind === 'source') line.append(el('small', '源稿', 'review-kind'));
      else {
        const thumb = image(assetUrl(release.id, item.id), '');
        thumb.loading = 'lazy';
        line.append(thumb);
      }
      line.append(el('span', item.name));
      line.title = assetDownloadPath(item);
      entry.append(line);
      if (status === 'changed') entry.append(thumbnails(before, row, item.id));
      return entry;
    }
    const groups = new Map();
    for (const item of release.items) {
      if (!ids.has(item.id)) continue;
      if (item.kind === 'source') list.append(asset(item));
      if (item.kind !== 'slice') continue;
      if (!groups.has(item.board)) groups.set(item.board, []);
      groups.get(item.board).push(item);
    }
    let first = true;
    for (const board of sliceBoards(release.items)) {
      const slices = groups.get(board.key) ?? [];
      const includesBoard = ids.has(board.id);
      if (!includesBoard && !slices.length) continue;
      const group = el('details', null, 'review-board');
      const heading = el('summary');
      heading.append(
        el('strong', board.name),
        el(
          'small',
          [includesBoard && '1 个画板', slices.length > 0 && `${slices.length} 张切图`]
            .filter(Boolean)
            .join(' · ')
        )
      );
      group.append(heading);
      if (includesBoard) group.append(asset(board));
      for (const slice of slices.slice(0, 3)) group.append(asset(slice));
      if (slices.length > 3) {
        const more = el('details', null, 'review-more');
        more.append(el('summary', `查看其余 ${slices.length - 3} 张`));
        more.addEventListener('toggle', () => {
          if (more.open && more.childElementCount === 1) more.append(...slices.slice(3).map(asset));
        });
        group.append(more);
      }
      group.open = first;
      first = false;
      list.append(group);
    }
  }
  for (const [key, label] of Object.entries(statuses)) {
    const count = row.summary[key].length;
    const choice = button(`${label} ${count}`, () => render(key));
    choice.dataset.change = key;
    choices.append(choice);
  }
  render(Object.keys(statuses).find((key) => row.summary[key].length) ?? 'added');
  return review;
}

export async function confirmDelivery(row, documentName, reload) {
  const before = row.comparisonBase ? await api('/releases/' + row.comparisonBase.id) : null;
  const body = modal(`确认交付 V${row.number}`);
  const header = el('div', null, 'review-file');
  header.append(
    el('strong', documentName),
    el('small', before ? `对照最近确认的交付 V${before.number}` : '首次交付', 'muted')
  );
  const review = reviewChanges(row, before);
  const note = el('textarea');
  note.value = row.note || '';
  note.required = true;
  note.maxLength = 1000;
  note.rows = 2;
  note.placeholder = '简要说明本次交付的变化';
  review.prepend(header, field('版本说明', note));
  const footer = el('footer', null, 'delivery-footer');
  body.append(review, footer);
  footer.append(
    button('取消', close),
    button(
      '确认并发布',
      async () => {
        if (!note.value.trim()) {
          note.value = '';
          note.reportValidity();
          note.focus();
          return;
        }
        try {
          await api(`/releases/${row.id}/confirm`, {
            note: note.value.trim(),
            revision: row.revision,
            comparisonBase: row.comparisonBase?.id ?? null
          });
        } catch (error) {
          if (error.status === 404 || error.status === 409) {
            close();
            await reload();
          }
          throw error;
        }
        close();
        await reload();
        notice('交付已发布');
      },
      'primary'
    )
  );
}
