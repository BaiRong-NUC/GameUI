import { api, el, select, time, image } from '../shared/ui.js';
import { kindName, assetUrl } from '../assets/asset-info.js';
import { versionGraph } from './version-graph.js';

const labels = { added: '新增', changed: '修改', removed: '删除', retained: '沿用' };

export function summary(parent, row) {
  const block = el('section', null, 'summary');
  block.append(el('h3', '相对上次确认交付'));
  for (const [key, title] of [
    ['added', '新增'],
    ['changed', '修改'],
    ['removed', '移除']
  ]) {
    const d = el('details');
    d.dataset.change = key;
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
  const counts = el('div', null, 'compare-counts');
  const graph = versionGraph(doc.releases, (release) => {
    graph.select(release);
    if (doc.releases.length < 2) return;
    b.value = release.id;
    a.value = doc.releases.find((r) => r.number === release.parentNumber)?.id ?? '';
    return load();
  });
  parent.append(graph.panel, controls, counts, preview, details);
  graph.select(row);
  const versions = doc.releases.map((r) => [r.id, 'V' + r.number + ' · ' + r.note]);
  if (versions.length < 2) {
    preview.append(el('p', '导入第二个版本后，即可按素材并排查看变化。', 'empty'));
    return;
  }
  const index = doc.releases.findIndex((v) => v.id === row.id),
    a = select(
      [['', '选择对比版本'], ...versions],
      doc.releases.find((r) => r.number === row.parentNumber)?.id ??
        doc.releases[index + 1]?.id ??
        ''
    ),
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
    graph.select(doc.releases.find((r) => String(r.id) === b.value));
    asset.hidden = !a.value;
    if (!a.value) {
      counts.replaceChildren();
      preview.replaceChildren();
      details.textContent = '此版本没有可查看的底本，可选择左侧版本进行对比。';
      return;
    }
    details.textContent = '';
    const pair = await Promise.all([api('/releases/' + a.value), api('/releases/' + b.value)]);
    if (stamp !== epoch) return;
    [left, right] = pair;
    const previous = asset.value;
    const pool = new Map([...left.items, ...right.items].map((i) => [i.id, i]));
    const before = new Map(left.items.map((i) => [i.id, i]));
    const after = new Map(right.items.map((i) => [i.id, i]));
    const totals = { added: 0, changed: 0, removed: 0, retained: 0 };
    const sorted = [...pool.values()]
      .map((item) => {
        const old = before.get(item.id),
          next = after.get(item.id);
        const status = !old
          ? 'added'
          : !next
            ? 'removed'
            : JSON.stringify(old) !== JSON.stringify(next)
              ? 'changed'
              : 'retained';
        totals[status]++;
        return { item, status };
      })
      .sort((a, b) => Number(a.status === 'retained') - Number(b.status === 'retained'));
    counts.replaceChildren();
    for (const [key, count] of Object.entries(totals)) {
      const badge = el('span', `${labels[key]} ${count}`, 'change-badge');
      badge.dataset.change = key;
      counts.append(badge);
    }
    asset.replaceChildren();
    for (const { item: i, status } of sorted) {
      const option = el(
        'option',
        labels[status] + ' · ' + kindName[i.kind] + ' · ' + i.name + ' #' + i.key
      );
      option.value = i.id;
      option.dataset.change = status;
      asset.append(option);
    }
    if ([...asset.options].some((o) => o.value === previous)) asset.value = previous;
    paint();
  }
  function paint() {
    asset.dataset.change = asset.selectedOptions[0]?.dataset.change || 'retained';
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
