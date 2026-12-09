import { api, button, el } from '../shared/ui.js';
import { formatBytes } from '../releases/storage-usage.js';

const colors = ['#237761', '#4489bd', '#d78d44', '#8771bc', '#c26778', '#509b9e'];
function percent(bytes, total) {
  const value = total ? (bytes / total) * 100 : 0;
  return value > 0 && value < 0.01 ? '<0.01%' : `${Number(value.toFixed(2))}%`;
}
function chart(title, rows, total, center, description) {
  const card = el('section', null, 'capacity-card');
  card.append(el('h2', title));
  const layout = el('div', null, 'capacity-layout');
  const ring = el('div', null, 'capacity-ring');
  ring.setAttribute('aria-hidden', 'true');
  let angle = 0;
  const stops = [];
  const list = el('div', null, 'capacity-legend');
  for (const row of rows) {
    if (row.bytes && total) {
      const start = angle;
      angle += (row.bytes / total) * 360;
      stops.push(`${row.color} ${start}deg ${angle}deg`);
    }
    const item = el('div', null, 'capacity-line');
    const dot = el('i');
    dot.style.background = row.color;
    item.append(
      dot,
      el('span', row.name),
      el('b', formatBytes(row.bytes)),
      el('small', percent(row.bytes, total))
    );
    list.append(item);
  }
  if (stops.length) ring.style.background = `conic-gradient(${stops.join(',')})`;
  const hole = el('div');
  hole.append(el('small', center), el('strong', formatBytes(total)));
  ring.append(hole);
  layout.append(ring, list);
  card.append(layout, el('p', description, 'muted'));
  return card;
}
export function storageDashboard() {
  const panel = el('main', null, 'capacity-dashboard');
  const head = el('header');
  const refresh = button('刷新', load);
  head.append(el('h1', '服务器存储'), refresh);
  const body = el('div');
  panel.append(head, body);
  async function load() {
    refresh.disabled = true;
    try {
      const data = await api('/admin/storage');
      const metrics = el('div', null, 'capacity-metrics');
      for (const [label, value] of [
        ['数据盘总容量', data.total],
        ['已用空间', data.total - data.free],
        ['可用空间', data.free]
      ]) {
        const metric = el('div');
        metric.append(el('span', label), el('strong', formatBytes(value)));
        metrics.append(metric);
      }
      const projects = data.projects
        .sort((a, b) => b.bytes - a.bytes || a.id - b.id)
        .map((p, i) => ({
          ...p,
          name: `${p.name} · #${p.id}`,
          color: colors[i] || `hsl(${(i * 137.5) % 360} 40% 48%)`
        }));
      const cards = el('div', null, 'capacity-charts');
      cards.append(
        chart(
          '数据盘空间分布',
          [
            { name: '项目文件', bytes: data.projectBytes, color: colors[0] },
            { name: '服务器内文件', bytes: data.other, color: '#929aa2' },
            { name: '可用空间', bytes: data.free, color: '#cbe6da' }
          ],
          data.total,
          '总容量',
          '服务器内文件包含其他文件、数据库开销和系统预留空间。'
        ),
        chart(
          '各项目存储占比',
          projects,
          data.projectBytes,
          '项目合计',
          '百分比按项目文件合计计算。同一内容在项目内只计一次，跨项目引用时均摊。'
        )
      );
      body.replaceChildren(metrics, cards);
    } catch (error) {
      body.replaceChildren(el('p', error.message));
    } finally {
      refresh.disabled = false;
    }
  }
  body.append(el('p', '正在读取数据盘…'));
  void load();
  return panel;
}
