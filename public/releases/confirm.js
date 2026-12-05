import { $, api, el, notice, button, modal, close, image } from '../shared/ui.js';
import { assetUrl } from '../assets/asset-info.js';
import { summary } from './comparison.js';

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
      el('small', item.path, 'mono')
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
export async function confirmDelivery(row, reload) {
  const before = row.comparisonBase ? await api('/releases/' + row.comparisonBase.id) : null;
  const body = modal(`确认交付 V${row.number}`);
  body.append(
    el(
      'p',
      before
        ? `对照最近确认的交付 V${before.number}。发布后研发可查看交付 V${row.number}。`
        : '首次确认交付，全部素材列为新增。'
    )
  );
  summary(body, row);
  for (const changed of row.summary.changed) {
    body.append(el('h3', changed.name), thumbnails(before, row, changed.id));
  }
  body.append(
    button(
      '确认并发布',
      async () => {
        try {
          await api(`/releases/${row.id}/confirm`, {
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
