import { openImage } from '../infra/image.js';
import { blendChannels } from './psd-blending.js';

export class UnsupportedAppearance extends Error {}

// Photoshop applies the effects at different stages of a layer's composition.
const order = [
  'dropShadow',
  'outerGlow',
  'gradientOverlay',
  'solidFill',
  'innerShadow',
  'innerGlow',
  'bevel',
  'stroke'
];
const clamp = (v) => Math.max(0, Math.min(1, v));
const rgb = (c) => c && [c.r, c.g, c.b].every(Number.isFinite);
const supportedBlend = (mode) => !mode || mode === 'normal' || blendChannels.has(mode);

export function layerStyles(layer) {
  if (!layer.effects || layer.effects.disabled) return [];
  const styles = [];
  for (const [key, values] of Object.entries(layer.effects)) {
    if (key === 'scale' || key === 'disabled') continue;
    for (const e of [].concat(values).reverse()) {
      if (e.enabled === false) continue;
      const gradient = e.gradient;
      const supported =
        order.includes(key) &&
        [e.size, e.distance, e.soften].every(
          (v) => !v || (v.units === 'Pixels' && v.value >= 0 && v.value <= 1000)
        ) &&
        supportedBlend(e.blendMode) &&
        !e.noise &&
        !e.jitter &&
        !e.dither &&
        !e.overprint &&
        (!e.interpolationMethod || e.interpolationMethod === 'classic') &&
        !e.useShape &&
        !e.useTexture &&
        (!e.contour?.curve || e.contour.curve.every((p) => p.x === p.y)) &&
        (!e.technique || ['smooth', 'softer'].includes(e.technique)) &&
        (!e.fillType || e.fillType === 'color') &&
        (key === 'bevel'
          ? e.style === 'inner bevel' &&
            rgb(e.highlightColor) &&
            rgb(e.shadowColor) &&
            supportedBlend(e.highlightBlendMode) &&
            supportedBlend(e.shadowBlendMode)
          : key === 'gradientOverlay'
            ? e.type === 'linear' &&
              e.align !== false &&
              gradient?.type === 'solid' &&
              gradient.colorStops?.length &&
              gradient.colorStops.every((s) => rgb(s.color))
            : rgb(e.color) && !gradient);
      if (!supported)
        throw new UnsupportedAppearance(`图层「${layer.name}」的 ${key} 样式参数暂不支持独立渲染`);
      styles.push({ key, e });
    }
  }
  return styles.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

export function needsBackdrop(styles) {
  return styles.some(({ key, e }) => {
    if (
      !['dropShadow', 'outerGlow', 'stroke'].includes(key) ||
      !e.blendMode ||
      e.blendMode === 'normal'
    )
      return false;
    const { r, g, b } = e.color;
    return (
      !(e.blendMode === 'multiply' && r === 0 && g === 0 && b === 0) &&
      !(e.blendMode === 'screen' && r === 255 && g === 255 && b === 255)
    );
  });
}

export function styleMargin(styles) {
  return Math.ceil(
    Math.max(
      0,
      ...styles.map(({ key, e }) =>
        !['gradientOverlay', 'solidFill'].includes(key)
          ? (e.size?.value ?? 0) * 1.6 + Math.abs(e.distance?.value ?? 0) + 2
          : 0
      )
    )
  );
}

// Signed distance from the alpha boundary, in pixels. Seed with fractional edge
// coverage to keep antialiasing on thin glyphs. Distances are positive inside.
function edgeDistances(alpha, w, h) {
  const d = new Float32Array(alpha.length);
  const inside = (i) => alpha[i] >= 128;
  for (let i = 0; i < d.length; i++) {
    const x = i % w,
      y = Math.floor(i / w),
      on = inside(i);
    const edge =
      (x ? inside(i - 1) !== on : on) ||
      (x + 1 < w ? inside(i + 1) !== on : on) ||
      (y ? inside(i - w) !== on : on) ||
      (y + 1 < h ? inside(i + w) !== on : on);
    d[i] = edge || (alpha[i] > 0 && alpha[i] < 255) ? Math.abs(alpha[i] / 255 - 0.5) : 1e6;
  }
  for (const dir of [1, -1]) {
    for (let n = 0; n < d.length; n++) {
      const i = dir === 1 ? n : d.length - 1 - n,
        x = i % w,
        j = i - dir * w;
      const hasPrev = dir === 1 ? x > 0 : x + 1 < w,
        hasNext = dir === 1 ? x + 1 < w : x > 0;
      if (hasPrev) d[i] = Math.min(d[i], d[i - dir] + 1);
      if (j >= 0 && j < d.length)
        d[i] = Math.min(
          d[i],
          d[j] + 1,
          hasPrev ? d[j - dir] + Math.SQRT2 : Infinity,
          hasNext ? d[j + dir] + Math.SQRT2 : Infinity
        );
    }
  }
  for (let i = 0; i < d.length; i++) if (!inside(i)) d[i] = -d[i];
  return d;
}

function mixPixel(out, p, color, coverage, mode) {
  const a = clamp(coverage),
    b = out[p + 3] / 255,
    total = a + b * (1 - a);
  if (!a) return;
  const blend = blendChannels.get(mode);
  for (let c = 0; c < 3; c++) {
    const s = c === 0 ? color.r : c === 1 ? color.g : color.b;
    const back = out[p + c],
      front = blend ? s + b * (blend(back, s) - s) : s;
    out[p + c] = Math.round((front * a + back * b * (1 - a)) / total);
  }
  out[p + 3] = Math.round(total * 255);
}

async function blur(mask, width, height, sigma) {
  if (sigma < 0.3) return mask;
  return openImage(mask, { raw: { width, height, channels: 1 } })
    .blur(sigma)
    .greyscale()
    .raw()
    .toBuffer();
}

function gradValue(stops, t, read) {
  if (t <= stops[0].location) return read(stops[0]);
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1],
      b = stops[i];
    if (t > b.location) continue;
    const f = clamp((t - a.location) / Math.max(1e-6, b.location - a.location)),
      mid = Math.max(0.001, Math.min(0.999, a.midpoint ?? 0.5));
    const weight = f < mid ? (0.5 * f) / mid : 0.5 + (0.5 * (f - mid)) / (1 - mid);
    return read(a) + (read(b) - read(a)) * weight;
  }
  return read(stops.at(-1));
}

export async function renderStyles(data, area, layer, styles, light) {
  const { width: w, height: h } = area;
  const alpha = Buffer.alloc(w * h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  const d = edgeDistances(alpha, w, h);
  const behind = Buffer.alloc(data.length);
  // Interior colours and effects share the original silhouette, even with zero fill.
  for (let i = 0; i < alpha.length; i++)
    data[i * 4 + 3] = Math.round(255 * (layer.fillOpacity ?? 1));
  for (const { key, e } of styles) {
    if (key === 'stroke') continue;
    const size = e.size?.value ?? 0;
    const angle = ((e.useGlobalLight ? light.angle : (e.angle ?? 0)) * Math.PI) / 180;
    const dx = Math.round(-Math.cos(angle) * (e.distance?.value ?? 0)),
      dy = Math.round(Math.sin(angle) * (e.distance?.value ?? 0));
    const outer = key === 'dropShadow' || key === 'outerGlow';
    let mask;
    if (outer || key === 'innerShadow' || key === 'innerGlow') {
      const spread = clamp((e.choke?.value ?? 0) / 100);
      mask = Buffer.alloc(alpha.length);
      for (let i = 0; i < mask.length; i++) {
        const x = (i % w) - dx,
          y = Math.floor(i / w) - dy,
          j = y * w + x;
        const valid = x >= 0 && x < w && y >= 0 && y < h;
        const a = valid ? alpha[j] / 255 : 0;
        const distance = valid ? d[j] : -1e6;
        mask[i] = Math.round(
          255 *
            (spread && size
              ? clamp((outer ? distance : -distance) + size * spread + 0.5)
              : outer
                ? a
                : 1 - a)
        );
      }
      mask = await blur(mask, w, h, size * (1 - spread) * 0.45);
    }
    let relief;
    if (key === 'bevel') {
      relief = Buffer.alloc(d.length);
      for (let i = 0; i < d.length; i++) {
        const t = clamp(d[i] / Math.max(1, size));
        relief[i] = Math.round(255 * (1 - (1 - t) ** 2));
      }
      relief = await blur(relief, w, h, Math.hypot(size * 0.2, e.soften?.value ?? 0));
    }
    let gradient;
    if (key === 'gradientOverlay') {
      const stops = e.gradient.colorStops,
        opacity = e.gradient.opacityStops;
      gradient = Array.from({ length: 256 }, (_, v) => ({
        r: gradValue(stops, v / 255, (s) => s.color.r),
        g: gradValue(stops, v / 255, (s) => s.color.g),
        b: gradValue(stops, v / 255, (s) => s.color.b),
        a: opacity?.length ? gradValue(opacity, v / 255, (s) => s.opacity) : 1
      }));
    }
    for (let i = 0; i < alpha.length; i++) {
      const p = i * 4,
        x = i % w,
        y = Math.floor(i / w);
      if (!outer && !alpha[i]) continue;
      let coverage = e.opacity ?? 1,
        color = e.color,
        mode = e.blendMode;
      if (mask) {
        let amount = mask[i] / 255;
        if (key === 'outerGlow' || key === 'innerGlow') {
          amount = clamp(amount / Math.max(0.01, (e.range ?? 0.5) * 2));
          if (key === 'innerGlow' && e.source === 'center') amount = 1 - amount;
        }
        coverage *= amount;
      } else if (relief) {
        const gx = (relief[i + (x + 1 < w ? 1 : 0)] - relief[i - (x ? 1 : 0)]) / 510;
        const gy = (relief[i + (y + 1 < h ? w : 0)] - relief[i - (y ? w : 0)]) / 510;
        const slope = size * (e.strength ?? 1) * (e.direction === 'down' ? -1 : 1);
        const z = ((e.useGlobalLight ? light.altitude : (e.altitude ?? 30)) * Math.PI) / 180;
        const shade =
          (Math.sin(z) + slope * Math.cos(z) * (-gx * Math.cos(angle) + gy * Math.sin(angle))) /
            Math.hypot(1, gx * slope, gy * slope) -
          Math.sin(z);
        coverage =
          shade > 0
            ? (shade * (e.highlightOpacity ?? 1)) / Math.max(0.01, 1 - Math.sin(z))
            : (-shade * (e.shadowOpacity ?? 1)) / Math.max(0.01, Math.sin(z));
        color = shade > 0 ? e.highlightColor : e.shadowColor;
        mode = shade > 0 ? e.highlightBlendMode : e.shadowBlendMode;
      } else if (gradient) {
        const width = layer.right - layer.left,
          height = layer.bottom - layer.top;
        const cx = layer.left + width * (0.5 + (e.offset?.x ?? 0)),
          cy = layer.top + height * (0.5 + (e.offset?.y ?? 0));
        const length =
          (Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle))) * (e.scale ?? 1);
        const t = clamp(
          0.5 +
            ((area.left + x + 0.5 - cx) * Math.cos(angle) -
              (area.top + y + 0.5 - cy) * Math.sin(angle)) /
              Math.max(1, length)
        );
        color = gradient[Math.round(255 * (e.reverse ? 1 - t : t))];
        coverage *= color.a;
      }
      mixPixel(outer ? behind : data, p, color, coverage, mode);
    }
  }
  for (let i = 0; i < alpha.length; i++) {
    const p = i * 4;
    mixPixel(
      behind,
      p,
      { r: data[p], g: data[p + 1], b: data[p + 2] },
      (alpha[i] * data[p + 3]) / 65025
    );
  }
  for (const { key, e } of styles) {
    if (key !== 'stroke') continue;
    const size = e.size?.value ?? 0;
    const outside = e.position === 'inside' ? 0 : e.position === 'center' ? size / 2 : size;
    for (let i = 0; i < alpha.length; i++) {
      const coverage = clamp(d[i] + outside + 0.5) * clamp(size - outside - d[i] + 0.5);
      mixPixel(behind, i * 4, e.color, coverage * (e.opacity ?? 1), e.blendMode);
    }
  }
  for (let i = 3; i < behind.length; i += 4)
    behind[i] = Math.round(behind[i] * (layer.opacity ?? 1));
  behind.copy(data);
}
