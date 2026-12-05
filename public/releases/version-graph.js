import { signature } from '../identity/signature.js';
import { button, el, time } from '../shared/ui.js';
import { storageLabel } from './storage-usage.js';

export function versionGraph(releases, choose) {
  const panel = el('section', null, 'version-graph');
  const heading = el('header');
  const open = el('a', '查看此版画板');
  heading.append(el('h3', '版本变化图'), storageLabel(null, 'graph-storage-total'), open);
  const viewport = el('div', null, 'graph-viewport');
  const canvas = el('div', null, 'graph-canvas');
  viewport.append(canvas);
  panel.append(heading, viewport);

  const nodes = new Map(releases.map((release) => [release.number, { release, children: [] }]));
  const roots = [];
  for (const node of [...nodes.values()].sort((a, b) => a.release.number - b.release.number)) {
    const parent = nodes.get(node.release.parentNumber);
    (parent?.children ?? roots).push(node);
  }
  // Continue the oldest child on the same row and start each sibling below its whole subtree.
  const pending = roots.toReversed().map((node) => ({ node, depth: 0 }));
  let row = 0,
    maxDepth = 0;
  while (pending.length) {
    const { node, depth } = pending.pop();
    const { release, children } = node;
    const x = depth * 21,
      y = row * 4;
    node.y = y;
    maxDepth = Math.max(maxDepth, depth);
    const parent = nodes.get(release.parentNumber);
    if (parent) {
      const branch = el('i', null, 'graph-edge');
      Object.assign(branch.style, {
        left: `${x - 7}rem`,
        top: `${parent.y + 1.5}rem`,
        height: `${y - parent.y}rem`
      });
      canvas.append(branch);
      if (parent.children[0] === node) {
        const stem = el('i', null, 'graph-stem');
        Object.assign(stem.style, { left: `${x - 8}rem`, top: `${y + 1.5}rem` });
        canvas.append(stem);
      }
      const delta = storageLabel(release.id, 'graph-storage-edge');
      Object.assign(delta.style, { left: `${x - 7}rem`, top: `${y + 1.5}rem` });
      canvas.append(delta);
    }
    const origin = parent
      ? `源自 V${parent.release.number}`
      : release.parentNumber === 0
        ? '起始版本'
        : release.parentNumber == null
          ? '底本未知'
          : '底本不可见';
    const nodeButton = button('', () => choose(release), 'graph-node');
    const detail = el('small', `V${release.number} · ${origin}`);
    if (!parent) detail.append(' · ', storageLabel(release.id));
    nodeButton.append(el('strong', release.note || '未填写版本说明'), detail);
    nodeButton.setAttribute(
      'aria-label',
      `V${release.number}，${origin}，${release.note || '未填写版本说明'}`
    );
    nodeButton.title = `${release.confirmed ? '已确认' : '草稿'} · ${signature(release.authorName, release.authorRemoved)} · ${time(release.created)}\n${release.note}`;
    Object.assign(nodeButton.style, { left: `${x}rem`, top: `${y}rem` });
    node.button = nodeButton;
    canvas.append(nodeButton);
    for (const child of children.toReversed()) pending.push({ node: child, depth: depth + 1 });
    if (!children.length) row++;
  }
  canvas.style.width = `${maxDepth * 21 + 13}rem`;
  canvas.style.height = `${Math.max(1, row) * 4 - 1}rem`;
  let active;
  function select(release) {
    active?.removeAttribute('aria-current');
    active = nodes.get(release.number).button;
    active.setAttribute('aria-current', 'true');
    const url = new URL(location.href);
    url.searchParams.set('version', release.id);
    url.searchParams.set('tab', 'board');
    open.href = url.href;
    open.textContent = `查看 V${release.number} 画板`;
    viewport.scrollLeft = active.offsetLeft - (viewport.clientWidth - active.offsetWidth) / 2;
    viewport.scrollTop = active.offsetTop - (viewport.clientHeight - active.offsetHeight) / 2;
  }
  return { panel, select };
}
