import { layerStyles, styleMargin } from './psd-styles.js';

export const isMarked = (layer) => /^-[hs]-/i.test(layer.name);
export const visible = (layer) => !layer.hidden && !layer.sliceHelper;

export function publishedName(layer) {
  return isMarked(layer) ? layer.name.slice(3).trim() || 'slice' : layer.name || '未命名';
}

export function intersect(a, b) {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom)
  };
}

export const hasArea = (r) => r.right > r.left && r.bottom > r.top;

export function expand(rect, margin) {
  return {
    left: rect.left - margin,
    top: rect.top - margin,
    right: rect.right + margin,
    bottom: rect.bottom + margin
  };
}

// PSD group records often have zero bounds. Include children's effect halos in
// the render area, but a clipped sibling can never enlarge its base's alpha.
export function extent(layer, styled = false) {
  let rect = layer;
  if (layer.children) {
    rect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const child of layer.children) {
      if (!visible(child) || child.clipping || child.adjustment) continue;
      const b = extent(child, styled);
      if (!hasArea(b)) continue;
      rect.left = Math.min(rect.left, b.left);
      rect.top = Math.min(rect.top, b.top);
      rect.right = Math.max(rect.right, b.right);
      rect.bottom = Math.max(rect.bottom, b.bottom);
    }
  }
  return styled && layer.effects ? expand(rect, styleMargin(layerStyles(layer))) : rect;
}

function boundsNoEffects(layer) {
  if (hasArea(layer)) return layer;
  // A shape-only record can have an original rectangle without raster channels.
  const descriptors = layer.vectorOrigination?.keyDescriptorList;
  if (descriptors?.length === 1 && !descriptors[0].keyShapeInvalidated) {
    const box = descriptors[0].keyOriginShapeBoundingBox;
    if (
      box &&
      [box.left, box.top, box.right, box.bottom].every(
        (edge) => edge?.units === 'Pixels' && Number.isFinite(edge.value)
      )
    )
      return {
        left: Math.floor(box.left.value),
        top: Math.floor(box.top.value),
        right: Math.ceil(box.right.value),
        bottom: Math.ceil(box.bottom.value)
      };
  }
  // Some vector rectangles retain only the four straight path segments.
  const mask = layer.vectorMask;
  const path = mask?.paths?.length === 1 && mask.paths[0];
  if (
    path &&
    !mask.disable &&
    !mask.invert &&
    !mask.fillStartsWithAllPixels &&
    !path.open &&
    path.knots.length === 4
  ) {
    const points = path.knots.map((k) => k.points);
    if (
      points.every(
        ([ax, ay, x, y, bx, by]) =>
          Number.isFinite(x) && Number.isFinite(y) && ax === x && bx === x && ay === y && by === y
      )
    ) {
      const x = points.map((p) => p[2]),
        y = points.map((p) => p[3]);
      return {
        left: Math.floor(Math.min(...x)),
        top: Math.floor(Math.min(...y)),
        right: Math.ceil(Math.max(...x)),
        bottom: Math.ceil(Math.max(...y))
      };
    }
  }
  return extent(layer);
}

function legacyGuide(layer) {
  // The bundled Photoshop example uses a literal size, e.g. -slice-48x48.
  return (
    !layer.children &&
    hasArea(layer) &&
    layer.name === `-slice-${layer.right - layer.left}x${layer.bottom - layer.top}`
  );
}

// Identify helpers in their source context before splitting the document into
// boards. Keep names and sibling positions intact for identity and clipping.
export function prepareFrames(psd) {
  const dirty = [];
  function visit(layer, shown, scope, ancestorEffects) {
    if (!layer.children) return;
    shown &&= !layer.hidden;
    scope = layer.artboard?.rect ?? scope;
    ancestorEffects ||= !!layer.effects && !layer.effects.disabled;
    const framed = !layer.artboard && /^-s-/i.test(layer.name);
    if (framed) {
      const helpers = layer.children.filter((c) => c.name === '-slice-' || legacyGuide(c));
      // Photoshop enumerates front to back, ag-psd stores bottom to top.
      const guide = helpers.findLast((c) => c.name === '-slice-') ?? helpers.at(-1);
      const frame = guide && boundsNoEffects(guide);
      if (frame && hasArea(frame)) layer.sliceFrame = frame;
      for (const helper of helpers) {
        helper.sliceHelper = true;
        if (shown && !helper.hidden) {
          // Group/guide effects or adjustments may extend beyond its raw rectangle.
          const bounds = boundsNoEffects(helper);
          const affected =
            ancestorEffects ||
            helper.effects ||
            helper.children ||
            helper.adjustment ||
            !hasArea(bounds)
              ? scope
              : intersect(scope, bounds);
          if (hasArea(affected)) dirty.push(affected);
        }
      }
    }
    for (const child of layer.children)
      if (!child.sliceHelper) visit(child, shown, scope, ancestorEffects);
    if (framed && !layer.sliceFrame) {
      const { left, top, right, bottom } = boundsNoEffects(layer);
      layer.sliceFrame = { left, top, right, bottom };
    }
  }
  const canvas = { left: 0, top: 0, right: psd.width, bottom: psd.height };
  for (const layer of psd.children ?? []) visit(layer, true, canvas, false);
  return dirty;
}
