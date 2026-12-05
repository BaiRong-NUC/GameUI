import { readPsd } from 'ag-psd';

export function layerMetadata(layers, width, height) {
  if (!Array.isArray(layers) || layers.length > 3000) throw Error('普通图层清单过大或无效');
  const seen = new Set();
  return layers.map((layer) => {
    const { layerId, x, y, width: w, height: h } = layer;
    if (
      !Number.isSafeInteger(layerId) ||
      seen.has(layerId) ||
      ![x, y, w, h].every(Number.isFinite) ||
      w <= 0 ||
      h <= 0 ||
      x < 0 ||
      y < 0 ||
      x + w > width ||
      y + h > height
    )
      throw Error('普通图层的 ID 或边界无效');
    seen.add(layerId);
    return {
      layerId,
      type: 'layer',
      name: String(layer.name || '图层').slice(0, 160),
      x,
      y,
      width: w,
      height: h
    };
  });
}

// ag-psd returns document coordinates. The inspector shows artboard-local pixels.
export function layersFromSource(bytes) {
  const psd = readPsd(bytes, {
    skipCompositeImageData: true,
    skipLayerImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true
  });
  const result = new Map();
  const walkBoards = (nodes) => {
    for (const board of nodes || []) {
      if (!board.artboard) {
        walkBoards(board.children);
        continue;
      }
      const rect = board.artboard.rect,
        layers = [];
      const walk = (children) => {
        for (const l of children || []) {
          if (l.hidden || /^-(?:x|slice)-/i.test(l.name || '')) continue;
          if (l.children) {
            walk(l.children);
            continue;
          }
          if (l.text || !Number.isSafeInteger(l.id)) continue;
          const x = Math.max(rect.left, l.left),
            y = Math.max(rect.top, l.top),
            w = Math.min(rect.right, l.right) - x,
            h = Math.min(rect.bottom, l.bottom) - y;
          if (w > 0 && h > 0)
            layers.push({
              layerId: l.id,
              name: l.name,
              x: x - rect.left,
              y: y - rect.top,
              width: w,
              height: h
            });
        }
      };
      walk(board.children);
      result.set(String(board.id), layers);
    }
  };
  walkBoards(psd.children);
  return result;
}
