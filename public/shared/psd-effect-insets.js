// Photoshop's layer bounds include the sampling margins of its effects, even
// when antialiased pixels there round to zero alpha in the exported PNG.
export function psdEffectInsets({
  styleDetails,
  globalAngle,
  type,
  contentBounds,
  x,
  y,
  width,
  height
}) {
  const result = [0, 0, 0, 0];
  if (!styleDetails || styleDetails.disabled) return result;
  const shape = type === 'shape' && contentBounds;
  const padding = shape
    ? [
        shape.x - x,
        shape.y - y,
        x + width - shape.x - shape.width,
        y + height - shape.y - shape.height
      ]
    : [0, 0, 0, 0];
  function include(left, top = left, right = left, bottom = top) {
    for (const [i, v] of [left, top, right, bottom].entries()) result[i] = Math.max(result[i], v);
  }
  for (const [kind, values] of Object.entries(styleDetails)) {
    for (const fx of [].concat(values)) {
      if (!fx || typeof fx !== 'object' || fx.enabled === false || fx.present === false) continue;
      const size = fx.size?.value || 0;
      if (kind === 'stroke' && size && fx.position !== 'inside') {
        include(Math.ceil(fx.position === 'center' ? size / 2 : size) + 2);
      } else if (
        kind === 'bevel' &&
        ['inner bevel', 'outer bevel', 'emboss', 'pillow emboss'].includes(fx.style)
      ) {
        const soften = fx.soften?.value || 0;
        const radius = size > 0 ? Math.max(2, Math.round(size)) : 0;
        const blur = soften > 0 ? Math.max(2, Math.round(soften)) : 0;
        const start = radius && blur ? radius + blur : Math.max(2, radius + blur + 1);
        const end = radius && blur ? start + 1 : radius + blur + 1;
        // Inner effects are clipped against the channel, including the transparent
        // padding between a live shape's path and its cached channel rectangle.
        include(
          ...[start, start, end, end].map((n, i) =>
            fx.style === 'inner bevel' ? Math.min(n + padding[i], 4 + padding[i]) : n
          )
        );
      } else if (['dropShadow', 'innerShadow', 'outerGlow', 'innerGlow'].includes(kind)) {
        const angle =
          ((fx.useGlobalLight ? (globalAngle ?? 120) : (fx.angle ?? 0)) * Math.PI) / 180;
        const distance = fx.distance?.value || 0;
        // Exact half-pixel displacements can arrive just below .5 after cos/sin.
        const dx = Math.round(-distance * Math.cos(angle) + 1e-8),
          dy = Math.round(distance * Math.sin(angle) + 1e-8);
        const inner = kind === 'innerShadow' || kind === 'innerGlow';
        // Spread dilates the mask before the remaining blur. Photoshop uses
        // an inclusive end pixel and two sampling pixels for a dilated mask.
        const spread = Math.round((size * (fx.choke?.value || 0)) / 100);
        const blur = Math.round(size) - spread;
        const dilation = spread ? spread + 2 : 0;
        const start = dilation + (blur > 0 ? Math.max(1, blur - 1) : inner ? 0 : 4);
        const end = dilation + (blur > 0 ? Math.max(2, blur) : inner ? 0 : 4);
        include(
          ...[start - dx, start - dy, end + dx, end + dy].map((n, i) =>
            inner ? Math.min(4 + padding[i], n) : n
          )
        );
      }
    }
  }
  return result;
}
