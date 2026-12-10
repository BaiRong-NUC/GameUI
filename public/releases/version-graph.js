import { signature } from '../identity/signature.js';
import { button, el, time } from '../shared/ui.js';
import { storageLabel } from './storage-usage.js';
import { numberedReleaseName } from './release-name.js';

import { branchLayout } from './branch-layout.js';
import { enableBranchSorting } from './branch-sort.js';

export function versionGraph(releases, choose, actions, title = '版本变化图', order) {
  let layout = order?.layout ?? branchLayout(releases);
  const single = releases.length === 1;
  const panel = el('section', null, `version-graph${single ? ' single-version' : ''}`);
  const heading = el('header');
  const open = el('a', '查看此版画板');
  const leaves = layout.lanes.length;
  if (choose) {
    heading.append(
      el('h3', single ? '1 个版本' : `${releases.length} 个版本 · ${leaves} 条分支`),
      storageLabel(null, 'graph-storage-total'),
      open
    );
  } else heading.append(el('h3', title));
  const viewport = el('div', null, 'graph-viewport');
  const canvas = el('div', null, 'graph-canvas');
  viewport.append(canvas);
  panel.append(heading, viewport);

  // Geometry in rem, shared with the node and connector styles.
  const width = 12,
    height = 5.75,
    gap = 6,
    lane = height + 1.75;
  canvas.style.setProperty('--node-width', `${width}rem`);
  canvas.style.setProperty('--node-height', `${height}rem`);
  canvas.style.setProperty('--edge-length', `${gap - 1}rem`);
  const sortable = order && layout.groups.length > 1;
  const gutter = sortable ? 2.5 : 0;
  const parts = new Map();
  for (const node of layout.nodes.values()) {
    const { release, parent } = node;
    const edge = parent && el('i', null, 'graph-edge');
    const stem = parent && el('i', null, 'graph-stem');
    const delta = parent && choose && storageLabel(release.id, 'graph-storage-edge');
    if (edge) canvas.append(edge, stem);
    if (delta) canvas.append(delta);
    const origin = parent
      ? `源自 V${parent.release.number}`
      : release.parentNumber === 0
        ? '起始版本'
        : release.parentNumber == null
          ? '底本未知'
          : '底本不可见';
    const slot = el('div', null, 'graph-slot');
    if (sortable) slot.draggable = true;
    const pick = choose
      ? button('', () => choose(release), 'graph-node')
      : el('div', null, 'graph-node impact-node');
    const label = el('span', null, 'branch-title');
    label.append(
      el('strong', numberedReleaseName(release)),
      el(
        'small',
        release.confirmed ? '已确认' : '草稿',
        release.confirmed ? 'branch-confirmed' : 'branch-draft'
      )
    );
    const meta = `${signature(release.authorName, release.authorRemoved)} · ${time(release.created)}`;
    const note = el('span', release.note || origin, 'graph-note');
    pick.append(label, note, el('small', meta, 'graph-meta'));
    if (!parent && choose) {
      const delta = el('small', `${origin} · `, 'graph-meta');
      delta.append(storageLabel(release.id));
      pick.append(delta);
    }
    pick.dataset.version = release.number;
    pick.setAttribute(
      'aria-label',
      [`V${release.number}`, origin, release.displayName, release.note || '未填写版本说明']
        .filter(Boolean)
        .join('，')
    );
    if (order) order.preview(pick, release, parent?.release);
    else pick.title = [origin, release.note, meta].filter(Boolean).join('\n');
    parts.set(release.number, { pick, slot, edge, stem, delta });
    slot.append(pick);
    canvas.append(slot);
    const [more, menu] = actions?.(release) ?? [];
    if (more) {
      more.classList.add('graph-more');
      slot.append(more);
      panel.append(menu);
    }
  }
  const handles = sortable
    ? enableBranchSorting(viewport, canvas, layout.groups.length, (from, to) => {
        const groups = [...layout.groups];
        groups.splice(to, 0, ...groups.splice(from, 1));
        layout = order.reorder(groups.flat());
        position();
      })
    : [];
  const dividers = Array.from({ length: leaves - 1 }, (_, i) => {
    const rule = el('div', null, 'lane-divider');
    rule.style.top = `${(i + 1) * lane - (lane - height) / 2}rem`;
    canvas.prepend(rule);
    return rule;
  });
  function position() {
    let maxDepth = 0;
    let group = -1;
    for (const [i, path] of layout.lanes.entries()) {
      const y = i * lane;
      if (!path[0].parent) {
        const handle = handles[++group];
        if (handle) {
          handle.style.top = `${y + height / 2}rem`;
          handle.setAttribute('aria-label', `拖动分支（起点 V${path[0].release.number}）`);
        }
      }
      if (i) dividers[i - 1].classList.toggle('root-divider', !path[0].parent);
      for (const node of path) {
        const { depth, parent, release } = node;
        const { slot, edge, stem, delta } = parts.get(release.number);
        maxDepth = Math.max(maxDepth, depth);
        const x = gutter + depth * (width + gap);
        slot.style.left = `${x}rem`;
        slot.style.top = `${y}rem`;
        slot.dataset.lane = group;
        if (!parent) continue;
        const start = parent.lane * lane + height / 2;
        Object.assign(edge.style, {
          left: `${x - gap + 1}rem`,
          top: `${start}rem`,
          height: `${y + height / 2 - start}rem`
        });
        Object.assign(stem.style, { left: `${x - gap}rem`, top: `${start}rem` });
        if (delta)
          Object.assign(delta.style, { left: `${x - gap + 1}rem`, top: `${y + height / 2}rem` });
      }
    }
    canvas.style.width = `${gutter + maxDepth * (width + gap) + width}rem`;
    canvas.style.setProperty('--graph-width', canvas.style.width);
    const contentHeight = Math.max(1, leaves) * lane - (lane - height);
    canvas.style.height = `${contentHeight}rem`;
    viewport.style.setProperty('--content-height', `${contentHeight + 3.5}rem`);
  }
  position();
  let zoom = 1;
  const tools = el('div', null, 'graph-tools'),
    percent = el('output', '100%');
  function scale(value) {
    zoom = Math.min(2, Math.max(0.05, value));
    canvas.style.zoom = zoom;
    percent.textContent = Math.round(zoom * 100) + '%';
  }
  const fit = () => {
    if (single) return;
    scale(
      Math.min(
        1,
        (viewport.clientWidth - 40) / canvas.offsetWidth,
        (viewport.clientHeight - 40) / canvas.offsetHeight
      )
    );
  };
  if (!single) {
    tools.append(
      button('−', () => scale(zoom / 1.25)),
      percent,
      button('＋', () => scale(zoom * 1.25)),
      button('适配', fit)
    );
    heading.append(tools);
  }
  let drag;
  viewport.onpointerdown = (e) => {
    if (single || e.button !== 0 || e.target.closest('a,button')) return;
    drag = [e.clientX, e.clientY, viewport.scrollLeft, viewport.scrollTop];
    viewport.setPointerCapture(e.pointerId);
  };
  viewport.onpointermove = (e) => {
    if (drag) viewport.scrollTo(drag[2] + drag[0] - e.clientX, drag[3] + drag[1] - e.clientY);
  };
  viewport.onlostpointercapture = () => {
    drag = null;
  };
  let active;
  function select(release) {
    active?.removeAttribute('aria-current');
    active = parts.get(release.number).pick;
    active.setAttribute('aria-current', 'true');
    const url = new URL(location.href);
    url.searchParams.set('version', release.id);
    url.searchParams.set('tab', 'board');
    open.href = url.href;
    open.textContent = `查看 V${release.number} 画板`;
    if (!single) {
      fit();
      scale(Math.max(0.78, zoom));
      if (sortable) {
        viewport.scrollTo(0, 0);
        return;
      }
      const bounds = active.getBoundingClientRect(),
        view = viewport.getBoundingClientRect();
      viewport.scrollBy(
        bounds.left - view.left - (view.width - bounds.width) / 2,
        bounds.top - view.top - (view.height - bounds.height) / 2
      );
    }
  }
  return { panel, select, fit };
}
