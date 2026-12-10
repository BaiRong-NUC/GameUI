// Shared by the inspector and code generators. Geometry is in source pixels;
// colours use sRGB bytes and alpha 0..1. Layer opacity is applied separately.
const clamp = (n, max = 1) => Math.max(0, Math.min(max, n));
const number = (v, fallback) => {
  const n = v?._value ?? v?.value ?? v;
  return Number.isFinite(n) ? n : fallback;
};
const fraction = (v, fallback = 1) => {
  const n = number(v);
  if (n === undefined) return fallback;
  return clamp(v?._value !== undefined || v?.units === 'Percent' ? n / 100 : n);
};
const enumValue = (v) => v?._value ?? v;
const round = (n) => Number(n.toFixed(3)) || 0;

export function reviewColor(value, opacity = 1) {
  if (typeof value === 'string' && /^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(value)) {
    const [r, g, b, alpha = 255] = value
      .slice(1)
      .match(/../g)
      .map((v) => parseInt(v, 16));
    return { r, g, b, a: (alpha / 255) * opacity };
  }
  if (!value) return null;
  const rgb = [value.r ?? value.red, value.g ?? value.green ?? value.grain, value.b ?? value.blue];
  if (!rgb.every(Number.isFinite)) return null;
  const [r, g, b] = rgb.map((n) => Math.round(clamp(n, 255)));
  // ag-psd's RGBA uses 0..255, including the byte value 1.
  return { r, g, b, a: (clamp(number(value.a, 255), 255) / 255) * opacity };
}

function gradient(fill, opacity, source) {
  const g = fill.gradient ?? fill;
  const raw = Array.isArray(g.colors);
  const location = (s) => clamp(number(s.location, 0) / (raw ? 4096 : 1));
  const midpoint = (s) => clamp(number(s.midpoint, raw ? 50 : 0.5) / (raw ? 100 : 1));
  const ordered = (stops) => stops.sort((a, b) => a.position - b.position);
  const colors = g.colorStops ?? g.colors;
  if (!Array.isArray(colors)) return null;
  const stops = ordered(
    colors
      .filter(Boolean)
      .map((s) => ({
        position: location(s),
        midpoint: midpoint(s),
        color: reviewColor(s.color)
      }))
      .filter((s) => s.color)
  );
  if (!stops.length) return null;
  const transparency = g.opacityStops ?? g.transparency;
  const alpha = ordered(
    (Array.isArray(transparency) ? transparency : []).filter(Boolean).map((s) => ({
      position: location(s),
      midpoint: midpoint(s),
      value: fraction(s.opacity)
    }))
  );
  function sample(entries, t, read) {
    const right = entries.findIndex((s) => s.position >= t);
    if (right <= 0) return read(right < 0 ? entries.at(-1) : entries[0]);
    const a = entries[right - 1],
      b = entries[right];
    if (t === b.position) return read(b);
    const ratio = (t - a.position) / (b.position - a.position);
    const mix =
      ratio < a.midpoint
        ? (0.5 * ratio) / a.midpoint
        : 0.5 + (0.5 * (ratio - a.midpoint)) / (1 - a.midpoint);
    return read(a) + (read(b) - read(a)) * mix;
  }
  // An independent transparency stop can lie between two colour stops.
  const combined = [...stops];
  for (const { position } of alpha) {
    if (combined.some((s) => s.position === position)) continue;
    const color = {};
    for (const channel of ['r', 'g', 'b', 'a']) {
      const n = sample(stops, position, (s) => s.color[channel]);
      color[channel] = channel === 'a' ? n : Math.round(n);
    }
    combined.push({ position, color });
  }
  const type = enumValue(fill.style ?? fill.type);
  return {
    kind: 'gradient',
    source,
    type: type === 'solid' ? 'linear' : (type ?? 'linear'),
    angle: number(fill.angle, 0),
    reverse: !!fill.reverse,
    scale: number(fill.scale, 1) / (fill.scale?._value !== undefined ? 100 : 1),
    stops: ordered(combined).map(({ position, color }) => ({
      position,
      color: {
        ...color,
        a: color.a * opacity * (alpha.length ? sample(alpha, position, (s) => s.value) : 1)
      }
    }))
  };
}

const positions = {
  insetFrame: 'inside',
  outsetFrame: 'outside',
  centeredFrame: 'center',
  strokeStyleAlignInside: 'inside',
  strokeStyleAlignOutside: 'outside',
  strokeStyleAlignCenter: 'center'
};
const names = {
  dropShadow: '外阴影',
  innerShadow: '内阴影',
  outerGlow: '外发光',
  innerGlow: '内发光',
  bevel: '斜面和浮雕',
  bevelEmboss: '斜面和浮雕',
  satin: '光泽',
  chromeFX: '光泽',
  solidFill: '颜色叠加',
  gradientOverlay: '渐变叠加',
  gradientFill: '渐变叠加',
  stroke: '描边',
  frameFX: '描边',
  patternOverlay: '图案叠加',
  patternFill: '图案叠加'
};

/** radii: [TL, TR, BR, BL] or null; fills: base then overlays in source order.
 * Color fill: {kind:'color', source:'fill'|'overlay', color}. Gradient fill:
 * {kind:'gradient', source, type, angle (Photoshop degrees), reverse, scale,
 * stops:[{position:0..1,color}]}. Shadows: {inset,x,y,blur,spread,color}.
 * Strokes: {width,position:'inside'|'center'|'outside',color}. Other enabled
 * effects have display metadata in other[]; no platform-specific CSS is implied.
 */
export function reviewEffects(item) {
  const fills = [],
    shadows = [],
    strokes = [],
    other = [];
  const opacity = fraction(item.opacity);
  const radii =
    Array.isArray(item.cornerRadii) &&
    item.cornerRadii.length === 4 &&
    item.cornerRadii.every((n) => Number.isFinite(n) && n >= 0)
      ? item.cornerRadii
      : item.type === 'shape' && Number.isFinite(item.radius) && item.radius >= 0
        ? Array(4).fill(item.radius)
        : null;
  function fill(value, alpha, source) {
    if (!value) return false;
    const paint = gradient(value, alpha, source);
    const color = paint ? null : reviewColor(value.color ?? value, alpha);
    if (paint) fills.push(paint);
    else if (color) fills.push({ kind: 'color', source, color });
    return !!(paint || color);
  }
  function stroke(width, position, color) {
    if (!(number(width) > 0)) return false;
    const p = enumValue(position);
    strokes.push({ width: number(width), position: positions[p] ?? p ?? 'center', color });
    return true;
  }
  const vector = item.vectorStroke;
  if (vector?.fillEnabled !== false)
    fill(item.vectorFill ?? item.fillColor, fraction(item.fillOpacity), 'fill');
  if (vector?.strokeEnabled === true) {
    const color = reviewColor(
      (vector.content ?? vector.strokeStyleContent)?.color,
      fraction(vector.opacity ?? vector.strokeStyleOpacity)
    );
    stroke(
      vector.lineWidth ?? vector.strokeStyleLineWidth,
      vector.lineAlignment ?? vector.strokeStyleLineAlignment,
      color
    );
  }
  stroke(item.strokeWidth, 'center', reviewColor(item.strokeColor));
  const data = item.styleDetails || {};
  if (!data.disabled && data.masterFXSwitch !== false)
    for (const [key, entries] of Object.entries(data)) {
      if (['_obj', 'scale', 'disabled', 'globalLightingAngle'].includes(key)) continue;
      const kind = key.replace(/Multi$/, '');
      if (!key.endsWith('Multi') && Array.isArray(data[kind + 'Multi'])) continue;
      for (const effect of [].concat(entries)) {
        if (
          !effect ||
          typeof effect !== 'object' ||
          effect.enabled === false ||
          effect.present === false
        )
          continue;
        const alpha = fraction(effect.opacity);
        const color = reviewColor(effect.color, alpha);
        if (kind === 'dropShadow' || kind === 'innerShadow') {
          const local = number(effect.localLightingAngle ?? effect.angle);
          const global = effect.useGlobalAngle ?? effect.useGlobalLight;
          const angle =
            ((global
              ? number(item.globalAngle ?? data.globalLightingAngle, local ?? 120)
              : (local ?? 120)) *
              Math.PI) /
            180;
          const distance = number(effect.distance, 0);
          const blur = number(effect.blur ?? effect.size, 0);
          const choke = effect.chokeMatte ?? effect.choke ?? effect.spread;
          const percent = choke?._unit === 'percentUnit' || choke?.units === 'Percent';
          shadows.push({
            inset: kind === 'innerShadow',
            x: round(-Math.cos(angle) * distance),
            y: round(Math.sin(angle) * distance),
            blur,
            spread: percent ? (blur * number(choke, 0)) / 100 : number(choke, 0),
            color
          });
        } else if (kind === 'frameFX' || kind === 'stroke') {
          stroke(effect.size, effect.position ?? effect.style, color);
        } else if (
          ['solidFill', 'gradientOverlay', 'gradientFill'].includes(kind) &&
          fill(effect, alpha, 'overlay')
        ) {
          continue;
        } else {
          other.push({
            name: names[kind] || kind,
            size: number(effect.size ?? effect.blur),
            color,
            highlight: reviewColor(effect.highlightColor, fraction(effect.highlightOpacity)),
            shade: reviewColor(effect.shadowColor, fraction(effect.shadowOpacity))
          });
        }
      }
    }
  if (!item.styleDetails && typeof item.effects === 'string') {
    for (const key of item.effects.split('、').filter(Boolean))
      other.push({ name: names[key] || key });
  }
  return { opacity, radii, fills, shadows, strokes, other };
}
