import { standaloneReviewLayers } from './psd-inspection.js';

const area = (rect) => rect.width * rect.height;
const key = (layer) => String(layer.sliceKey ?? layer.layerId);

// The PNG is the visual reference. Picking uses the Photoshop stack and the
// exported frames, so even completely covered content can be inspected.
export function reviewHitTest(board, slices, standalone, boardSlices = slices) {
  const source = standalone ? standaloneReviewLayers(board, boardSlices) : (board.layers ?? []);
  const layers = source.filter((layer) => !layer.hidden && !layer.helper);
  const byId = new Map(layers.map((layer) => [String(layer.layerId), layer]));
  const frames = new Map(slices.filter((s) => s.marked).map((s) => [String(s.key), s]));
  const owners = new Map();
  const represented = new Set();
  const ordered = [],
    unordered = [],
    groups = [];
  layers.forEach((layer, index) => {
    const frame = frames.get(key(layer));
    let item = layer;
    if (frame) {
      item = { ...layer, ...frame };
      if (standalone && frame.mode === 'tight' && (layer.contentBounds || layer.type === 'group')) {
        const { x, y, width, height } = layer;
        Object.assign(item, { x, y, width, height });
      }
    }
    if (!(item.width > 0 && item.height > 0)) return;
    represented.add(key(layer));
    const seen = new Set();
    for (let id = layer.parentId; id != null && !seen.has(id);) {
      seen.add(id);
      const parent = byId.get(String(id));
      if (!parent) break;
      if (frames.has(key(parent))) {
        owners.set(item, key(parent));
        break;
      }
      id = parent.parentId;
    }
    if (item.type === 'group' && !frame) groups.push(item);
    else if (Number.isFinite(layer.zOrder)) ordered.push({ item, order: layer.zOrder });
    // Older standalone snapshots enumerate siblings back to front.
    else if (standalone) ordered.push({ item, order: -index });
    else unordered.push(item);
  });
  for (const slice of slices) if (!represented.has(String(slice.key))) unordered.push(slice);
  ordered.sort((a, b) => a.order - b.order);
  const painted = ordered.map((entry) => entry.item);
  unordered.sort((a, b) => area(a) - area(b));
  groups.sort((a, b) => area(a) - area(b));
  function coversBoard(item) {
    return item.width >= board.width && item.height >= board.height;
  }
  return (point) => {
    if (!point) return [];
    const contains = (item) =>
      point.x >= item.x &&
      point.x < item.x + item.width &&
      point.y >= item.y &&
      point.y < item.y + item.height;
    const stack = painted.filter(contains),
      fallback = unordered.filter(contains);
    const hits =
      fallback.length && (!stack.length || area(fallback[0]) < area(stack[0]))
        ? [...fallback, ...stack]
        : [...stack, ...fallback];
    // A full-canvas transparent smart object has a hit rectangle at every point.
    hits.sort((a, b) => Number(coversBoard(a)) - Number(coversBoard(b)));
    hits.push(...groups.filter(contains));
    const top = hits[0];
    if (!top) return hits;
    const frame = top.marked
      ? top
      : hits.find((item) => item.marked && String(item.key) === owners.get(top));
    if (frame && (top === frame || (top.type !== 'text' && top.name === frame.name))) {
      // Decorative children often share the exported icon's name. Its text and
      // independently named glyphs have their own selectable rectangles.
      const child = hits.find(
        (item) =>
          owners.get(item) === String(frame.key) &&
          item.type !== 'group' &&
          (item.type === 'text' || item.name !== frame.name)
      );
      const first = child ?? frame;
      return [first, ...hits.filter((item) => item !== first)];
    }
    return hits;
  };
}
