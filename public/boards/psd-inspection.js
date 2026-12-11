import { psdEffectInsets } from '../shared/psd-effect-insets.js';

export function standaloneReviewLayers(board, slices) {
  const layers = board.layers || [];
  const children = new Map(),
    sprites = new Map(slices.map((s) => [String(s.key), s]));
  for (const layer of layers) {
    if (!children.has(layer.parentId)) children.set(layer.parentId, []);
    children.get(layer.parentId).push(layer);
  }
  const result = new Map();
  function visit(layer, ancestors) {
    const inset = psdEffectInsets(layer);
    const total = inset.map((v, i) => ancestors[i] + v);
    const sprite = sprites.get(String(layer.sliceKey ?? layer.layerId));
    // Without effects the independently rendered alpha bounds can recover
    // transparency and masks absent from the older layer metadata.
    const source =
      layer.contentBounds ||
      (!layer.clipping && !inset.some(Boolean) && sprite?.marked === false ? sprite : layer);
    let { x, y, width, height } = source;
    if (layer.type === 'group') {
      const members = (children.get(layer.layerId) || [])
        .map((child) => visit(child, total))
        .filter(
          (child) =>
            !child.hidden && !child.helper && !child.clipping && child.width > 0 && child.height > 0
        );
      if (members.length) {
        x = Math.min(...members.map((c) => c.x));
        y = Math.min(...members.map((c) => c.y));
        width = Math.max(...members.map((c) => c.x + c.width)) - x;
        height = Math.max(...members.map((c) => c.y + c.height)) - y;
      }
    } else if (width > 0 && height > 0) {
      const left = Math.max(0, Math.min(board.width, x - total[0]));
      const top = Math.max(0, Math.min(board.height, y - total[1]));
      width = Math.max(0, Math.min(board.width, x + width + total[2]) - left);
      height = Math.max(0, Math.min(board.height, y + height + total[3]) - top);
      x = left;
      y = top;
    }
    const item = { ...layer, x, y, width, height };
    result.set(layer, item);
    return item;
  }
  const ids = new Set(layers.map((l) => l.layerId));
  for (const layer of layers) if (!ids.has(layer.parentId)) visit(layer, [0, 0, 0, 0]);
  return layers.map((l) => result.get(l) ?? l);
}
