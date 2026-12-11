import { api, button, el, modal } from '../shared/ui.js';
import { formatBytes } from '../releases/storage-usage.js';

const colors = ['#3479ef', '#5fadc9', '#d78d44', '#8771bc', '#c26778', '#509b9e'];
function percent(bytes, total) {
  const value = total ? (bytes / total) * 100 : 0;
  return value > 0 && value < 0.01 ? '<0.01%' : `${Number(value.toFixed(2))}%`;
}
function storageRing(rows, total, label, amount = total, highlighted) {
  const ring = el('div', null, 'capacity-ring');
  ring.setAttribute('role', 'img');
  ring.setAttribute('aria-label', `${label} ${formatBytes(amount)}`);
  let angle = 0;
  const stops = [];
  for (const row of rows) {
    if (!row.bytes || !total) continue;
    const start = angle;
    angle += (row.bytes / total) * 360;
    const color = highlighted && !highlighted.has(row) ? 'var(--line)' : row.color;
    stops.push(`${color} ${start}deg ${angle}deg`);
  }
  if (stops.length) ring.style.background = `conic-gradient(${stops.join(',')})`;
  const hole = el('div');
  hole.append(el('small', label), el('strong', formatBytes(amount)));
  ring.append(hole);
  return ring;
}
function chart(title, rows, total, center, description, action) {
  const card = el('section', null, 'capacity-card');
  const head = el('div', null, 'capacity-card-head');
  head.append(el('h2', title));
  if (action) head.append(action);
  const layout = el('div', null, 'capacity-layout');
  const list = el('div', null, 'capacity-legend');
  for (const row of rows) {
    const item = el('div', null, 'capacity-line');
    const dot = el('i');
    dot.style.background = row.color;
    const name = el('span', row.name);
    name.title = row.name;
    item.append(dot, name, el('b', formatBytes(row.bytes)), el('small', percent(row.bytes, total)));
    list.append(item);
  }
  if (!rows.length) list.append(el('p', '暂无项目文件', 'muted'));
  layout.append(storageRing(rows, total, center), list);
  card.append(head, layout, el('p', description, 'muted'));
  return card;
}

function openProjectDetails(projects, total) {
  const body = modal('项目存储详情');
  const details = el('div', null, 'capacity-details');
  const figure = el('figure', null, 'capacity-detail-figure');
  const plot = el('div');
  const count = el('figcaption');
  count.setAttribute('role', 'status');
  figure.append(plot, count);
  const list = el('div', null, 'capacity-detail-list');
  const search = el('input');
  search.type = 'search';
  search.placeholder = '搜索项目名称';
  search.setAttribute('aria-label', search.placeholder);
  const scroll = el('div', null, 'capacity-detail-scroll');
  const table = el('table');
  table.setAttribute('aria-label', '项目存储明细');
  const headings = table.createTHead().insertRow();
  for (const title of ['项目', '占用空间', '占比']) {
    const th = el('th', title);
    th.scope = 'col';
    headings.append(th);
  }
  const rows = table.createTBody();
  const entries = projects.map((project) => {
    const row = rows.insertRow();
    const dot = el('i');
    dot.style.background = project.color;
    row.insertCell().append(dot, project.name);
    row.insertCell().textContent = formatBytes(project.bytes);
    row.insertCell().textContent = percent(project.bytes, total);
    return { project, row };
  });
  const empty = rows.insertRow();
  const message = empty.insertCell();
  message.colSpan = 3;
  message.className = 'capacity-detail-empty';
  scroll.append(table);
  list.append(search, scroll);
  details.append(figure, list);
  body.append(
    details,
    el(
      'p',
      '占比按全部项目的文件总量计算。项目内相同文件计一次，跨项目共享的文件按项目均摊。',
      'muted capacity-detail-note'
    )
  );

  function filter() {
    const query = search.value.trim().toLowerCase();
    const matches = new Set();
    let amount = 0;
    for (const { project, row } of entries) {
      row.hidden = !project.name.toLowerCase().includes(query);
      if (!row.hidden) {
        matches.add(project);
        amount += project.bytes;
      }
    }
    plot.replaceChildren(
      storageRing(projects, total, query ? '匹配项目合计' : '项目合计', amount, matches)
    );
    count.textContent = query
      ? `匹配 ${matches.size} / ${projects.length} 个项目 · ${percent(amount, total)}`
      : `共 ${projects.length} 个项目`;
    empty.hidden = matches.size > 0;
    message.textContent = query ? '没有匹配的项目' : '暂无项目';
    scroll.scrollTop = 0;
  }
  search.addEventListener('input', filter);
  filter();
  search.focus();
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
      const projectCapacity = data.projectBytes + data.free;
      const metrics = el('div', null, 'capacity-metrics');
      for (const [label, value] of [
        ['项目存储总容量', projectCapacity],
        ['已用容量', data.projectBytes],
        ['剩余容量', data.free]
      ]) {
        const metric = el('div');
        metric.append(el('span', label), el('strong', formatBytes(value)));
        metrics.append(metric);
      }
      const projects = data.projects
        .sort((a, b) => b.bytes - a.bytes || a.id - b.id)
        .map((p, i) => ({
          ...p,
          color: p.bytes ? colors[i] || `hsl(${(i * 137.5) % 360} 40% 48%)` : '#bdc5cf'
        }));
      const occupied = projects.filter((p) => p.bytes > 0);
      const leading = occupied.slice(0, 3);
      const rest = occupied.slice(leading.length);
      if (rest.length)
        leading.push({
          name: `其他 ${rest.length} 个项目`,
          bytes: rest.reduce((sum, p) => sum + p.bytes, 0),
          color: '#909baa'
        });
      const details = button(
        '查看详情',
        () => openProjectDetails(projects, data.projectBytes),
        'capacity-detail-trigger'
      );
      details.setAttribute('aria-haspopup', 'dialog');
      const cards = el('div', null, 'capacity-charts');
      cards.append(
        chart(
          '数据盘空间分布',
          [
            { name: '项目文件', bytes: data.projectBytes, color: colors[0] },
            { name: '服务器内文件', bytes: data.other, color: '#929aa2' },
            { name: '可用空间', bytes: data.free, color: '#d5e5ff' }
          ],
          data.total,
          '总容量',
          '服务器内文件包含其他文件、数据库开销和系统预留空间。'
        ),
        chart(
          '各项目存储占比',
          leading,
          data.projectBytes,
          '项目合计',
          `共 ${projects.length} 个项目，${occupied.length} 个已占用存储空间。`,
          details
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
