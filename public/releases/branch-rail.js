import { ancestry } from './branch-layout.js';

// Slots are reused once a line reaches its final dot, including after a root is removed.
export function railLines(lanes, selected) {
  const ends = [];
  const tracks = lanes.map((path) => {
    const start = (path[0].parent ?? path[0]).index;
    let track = ends.findIndex((end) => end < start);
    if (track < 0) track = ends.length;
    ends[track] = path.at(-1).index;
    return track;
  });
  const width = Math.min(70, 20 + (ends.length - 1) * 10);
  const x = (lane) => 9 + (tracks[lane] * (width - 18)) / Math.max(1, ends.length - 1);
  const y = (node) => node.index * 64 + 22;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', width);
  svg.setAttribute('height', lanes.reduce((sum, path) => sum + path.length, 0) * 64);
  const active = ancestry(selected);
  function shape(tag, attrs, cls) {
    const item = document.createElementNS(svg.namespaceURI, tag);
    for (const [k, v] of Object.entries(attrs)) item.setAttribute(k, v);
    item.setAttribute('class', cls);
    svg.append(item);
  }
  for (const path of lanes)
    for (const node of path) {
      const p = node.parent;
      if (!p) continue;
      const a = x(p.lane),
        b = x(node.lane),
        top = y(p);
      const bend = Math.sign(b - a) * Math.min(5, Math.abs(b - a));
      const route = a === b ? '' : `H${b - bend} Q${b} ${top} ${b} ${top + Math.abs(bend)}`;
      shape(
        'path',
        { d: `M${a} ${top} ${route} V${y(node)}` },
        active.has(node.release.number) ? 'on' : ''
      );
    }
  for (const path of lanes)
    for (const node of path) {
      const cx = x(node.lane),
        cy = y(node);
      if (node === selected) shape('circle', { cx, cy, r: 6 }, 'ring');
      shape('circle', { cx, cy, r: 3.3 }, active.has(node.release.number) ? 'on' : '');
    }
  return svg;
}
