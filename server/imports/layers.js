// Before the plugin wrote the marked flag, the original -h- / -s- name was exported.
export function isPluginSliceMarked(slice) {
  if (typeof slice.marked === 'boolean') return slice.marked;
  return /^-h-./i.test(slice.name) || (slice.type === 'group' && /^-s-./i.test(slice.name));
}

export function pluginSliceMode(slice) {
  if (!isPluginSliceMarked(slice)) return undefined;
  if (slice.marked === undefined) return /^-h-/i.test(slice.name) ? 'tight' : 'frame';
  return slice.mode;
}

// Both Photoshop's action descriptor and ag-psd can supply the four measured corners.
export function shapeMetadata({ vectorFill, vectorStroke, shapeRadii }) {
  const corners = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'].map((key) => {
    const v = shapeRadii?.[key];
    if ((v?._unit && v._unit !== 'pixelsUnit') || (v?.units && v.units !== 'Pixels'))
      return undefined;
    return v?._value ?? v?.value ?? v;
  });
  return {
    ...(vectorFill && typeof vectorFill === 'object' && { vectorFill }),
    ...(vectorStroke && typeof vectorStroke === 'object' && { vectorStroke }),
    ...(corners.every((n) => Number.isFinite(n) && n >= 0) && { cornerRadii: corners })
  };
}

export function layerAppearance(layer) {
  return {
    ...(layer.styleDetails &&
      typeof layer.styleDetails === 'object' && { styleDetails: layer.styleDetails }),
    ...(Number.isFinite(layer.globalAngle) && { globalAngle: layer.globalAngle }),
    ...(Number.isFinite(layer.fillOpacity) &&
      layer.fillOpacity >= 0 &&
      layer.fillOpacity <= 1 && { fillOpacity: layer.fillOpacity }),
    ...(Number.isFinite(layer.opacity) &&
      layer.opacity >= 0 &&
      layer.opacity <= 1 && { opacity: layer.opacity })
  };
}

export function layerMetadata(layers, width, height, native = false) {
  if (!Array.isArray(layers)) throw Error('普通图层清单无效');
  const seen = new Set();
  return layers.map((layer) => {
    const { layerId, x, y, width: w, height: h } = layer;
    if (
      !Number.isSafeInteger(layerId) ||
      seen.has(layerId) ||
      ![x, y, w, h].every(Number.isFinite) ||
      (native ? w < 0 || h < 0 : w <= 0 || h <= 0) ||
      x < 0 ||
      y < 0 ||
      x + w > width ||
      y + h > height
    )
      throw Error('普通图层的 ID 或边界无效');
    seen.add(layerId);
    return {
      layerId,
      type:
        native && ['group', 'shape', 'smart-object', 'adjustment'].includes(layer.type)
          ? layer.type
          : 'layer',
      ...(native
        ? {
            ...layerAppearance(layer),
            ...(layer.type === 'shape' && shapeMetadata(layer)),
            parentId: layer.parentId,
            depth: layer.depth,
            hidden: !!layer.hidden,
            zOrder: layer.zOrder
          }
        : {}),
      name: String(layer.name || '图层').slice(0, 160),
      x,
      y,
      width: w,
      height: h
    };
  });
}

// ag-psd returns document coordinates. The inspector shows artboard-local pixels.
export function layersFromPsd(psd) {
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
