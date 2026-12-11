import { layerStyles, styleMargin } from './psd-styles.js';
import { psdEffectInsets } from '../../public/shared/psd-effect-insets.js';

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
  const shape = inspectionContentBounds(layer, { x: 0, y: 0 });
  if (shape)
    return {
      left: shape.x,
      top: shape.y,
      right: shape.x + shape.width,
      bottom: shape.y + shape.height
    };
  return hasArea(layer) ? layer : extent(layer);
}

// Live shapes store their actual path separately from the padded PSD channel
// rectangle. Preserve the latter for raster exports, and use the path for specs.
export function inspectionContentBounds(layer, board) {
  const mask = layer.vectorMask;
  if (mask?.disable || mask?.invert || mask?.fillStartsWithAllPixels) return;
  const origins = layer.vectorOrigination?.keyDescriptorList;
  const origin =
    origins?.length === 1 &&
    !origins[0].keyShapeInvalidated &&
    origins[0].keyOriginShapeBoundingBox;
  let bounds;
  if (
    origin &&
    ['left', 'top', 'right', 'bottom'].every(
      (k) => origin[k]?.units === 'Pixels' && Number.isFinite(origin[k].value)
    )
  ) {
    bounds = ['left', 'top', 'right', 'bottom'].map((k) => origin[k].value);
  } else {
    // Some guides only store the four straight sides. Open lines with round
    // caps use the bounds of their endpoints expanded by half the stroke.
    const p = mask?.paths?.length === 1 ? mask.paths[0] : undefined;
    if (
      !p?.knots?.length ||
      (p.open ? layer.vectorStroke?.lineCapType !== 'round' : p.knots.length !== 4)
    )
      return;
    const points = p.knots.map((k) => k.points);
    if (
      !points.every(
        ([a, b, x, y, c, d]) =>
          Number.isFinite(x) && Number.isFinite(y) && a === x && c === x && b === y && d === y
      )
    )
      return;
    const xs = points.map((point) => point[2]),
      ys = points.map((point) => point[3]);
    bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  const stroke = layer.vectorStroke;
  const width =
    stroke?.strokeEnabled && stroke.lineWidth?.units === 'Pixels' ? stroke.lineWidth.value : 0;
  const pad = width * ({ outside: 1, center: 0.5 }[stroke?.lineAlignment] || 0);
  // Rasterized vector paths resolve subpixel coordinates before rounding out
  // to full pixels. A near-integer path edge needn't cover an extra column.
  const [left, top, right, bottom] = bounds.map((n, i) => {
    const edge = Math.round((i < 2 ? n - pad : n + pad) * 32) / 32;
    return i < 2 ? Math.floor(edge) : Math.ceil(edge);
  });
  if (right > left && bottom > top)
    return { x: left - board.x, y: top - board.y, width: right - left, height: bottom - top };
}

// The plugin uses the Photoshop descriptor as the PNG canvas for a tight leaf.
// Clipping and arbitrary masks can change its silhouette independently of the channel.
export function tightEffectFrame(layer, parents, globalAngle) {
  if (layer.children || !hasArea(layer) || !/^-h-/i.test(layer.name)) return;
  const masked = (l) => [l.mask, l.realMask].some((mask) => mask && !mask.disabled);
  if (masked(layer) || parents.some((p) => masked(p) || (p.vectorMask && !p.vectorMask.disable)))
    return;
  const shape =
    (layer.vectorFill || layer.vectorStroke) && inspectionContentBounds(layer, { x: 0, y: 0 });
  if (layer.vectorMask && !layer.vectorMask.disable && !shape) return;
  const channel = {
    x: layer.left,
    y: layer.top,
    width: layer.right - layer.left,
    height: layer.bottom - layer.top
  };
  const insets = psdEffectInsets({
    ...channel,
    type: shape ? 'shape' : 'layer',
    contentBounds: shape,
    styleDetails: layer.effects,
    globalAngle
  });
  if (!insets.some(Boolean)) return;
  const { x, y, width, height } = shape || channel;
  return {
    left: x - insets[0],
    top: y - insets[1],
    right: x + width + insets[2],
    bottom: y + height + insets[3]
  };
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
