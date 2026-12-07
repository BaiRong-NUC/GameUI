import sharp from 'sharp';

import { getLayerImageData, getLayerMaskImageData, getLayerRealMaskImageData } from 'ag-psd';
import { adjustmentChannel, blendChannels } from './psd-blending.js';
import { vectorAlpha } from './psd-vector-mask.js';

const guide = /^-slice-/i;
const visible = (layer) => !layer.hidden && !guide.test(layer.name) && !/^-x-/i.test(layer.name);
class UnsupportedAppearance extends Error {}

function extent(layer) {
  if (!layer.children) return layer;
  const bounds = layer.children
    .filter((child) => visible(child) && !child.clipping)
    .map(extent)
    .filter((b) => b.right > b.left && b.bottom > b.top);
  return {
    left: Math.min(...bounds.map((b) => b.left)),
    top: Math.min(...bounds.map((b) => b.top)),
    right: Math.max(...bounds.map((b) => b.right)),
    bottom: Math.max(...bounds.map((b) => b.bottom))
  };
}

function pixelMask(layer, mask, reserve) {
  if (!mask || mask.disabled) return null;
  if (
    mask.userMaskFeather ||
    mask.positionRelativeToLayer ||
    (mask.fromVectorData && !layer.vectorMask)
  )
    throw new UnsupportedAppearance(`图层「${layer.name}」的蒙版暂不支持独立渲染`);
  const { left, top, right, bottom, defaultColor, userMaskDensity = 1 } = mask;
  const width = right - left,
    height = bottom - top;
  let pixels;
  if (width && height) {
    reserve(width * height);
    pixels =
      mask === layer.realMask ? getLayerRealMaskImageData(layer) : getLayerMaskImageData(layer);
    if (!pixels || pixels.width !== width || pixels.height !== height)
      throw Error(`缺少蒙版像素：${layer.name}`);
  }
  return (x, y) => {
    const gray =
      x >= left && x < right && y >= top && y < bottom
        ? pixels.data[((y - top) * width + x - left) * 4]
        : defaultColor;
    return 1 - userMaskDensity * (1 - gray / 255);
  };
}

async function maskForLayer(layer, area, reserve) {
  const vector = layer.vectorMask;
  // A rendered user-mask channel can already include the vector shape. Where
  // both exist, the real channel is the original pixel mask.
  const useStoredVector =
    vector &&
    !vector.disable &&
    layer.mask?.fromVectorData &&
    !layer.mask.disabled &&
    !layer.realMask;
  const mask =
    layer.realMask ?? (layer.mask?.fromVectorData && !useStoredVector ? null : layer.mask);
  const raster = pixelMask(layer, mask, reserve);
  if (!vector || vector.disable || useStoredVector) return raster;
  if (layer.mask?.vectorMaskFeather)
    throw new UnsupportedAppearance(`图层「${layer.name}」的矢量蒙版使用了羽化`);
  const path = await vectorAlpha(vector, area, reserve);
  const density = layer.mask?.vectorMaskDensity ?? 1;
  return (x, y) => (raster ? raster(x, y) : 1) * (1 - density * (1 - path(x, y)));
}

// Composite only the marked subtree onto transparent pixels. The document preview
// includes backgrounds, siblings and frame guides and cannot supply a slice's alpha.
async function paint(layer, area, target, reserve, atop = false) {
  if (!visible(layer)) return;
  const blend = blendChannels.get(layer.blendMode);
  if (layer.effects && !layer.effects.disabled)
    throw new UnsupportedAppearance(`图层「${layer.name}」使用了图层样式`);
  if (!blend && ![undefined, 'normal', 'pass through'].includes(layer.blendMode))
    throw new UnsupportedAppearance(`图层「${layer.name}」使用了 ${layer.blendMode} 混合模式`);
  const maskAlpha = await maskForLayer(layer, area, reserve);
  let pixels,
    left = layer.left,
    top = layer.top;
  const opacity = (layer.opacity ?? 1) * (layer.fillOpacity ?? 1);
  if (layer.adjustment) {
    const adjust = adjustmentChannel(layer.adjustment);
    if (!adjust)
      throw new UnsupportedAppearance(
        `图层「${layer.name}」的 ${layer.adjustment.type} 调整暂不支持独立渲染`
      );
    for (let y = 0; y < area.height; y++)
      for (let x = 0; x < area.width; x++) {
        const p = (y * area.width + x) * 4;
        if (!target[p + 3]) continue;
        const strength = opacity * (maskAlpha ? maskAlpha(x + area.left, y + area.top) : 1);
        const luminance = 0.299 * target[p] + 0.587 * target[p + 1] + 0.114 * target[p + 2];
        for (let c = 0; c < 3; c++) {
          const current = target[p + c],
            adjusted = adjust(current, c, luminance);
          target[p + c] = Math.round(
            current + strength * ((blend ? blend(current, adjusted) : adjusted) - current)
          );
        }
      }
    return;
  }
  if (layer.children) {
    const grouped =
      opacity !== 1 || maskAlpha !== null || atop || layer.blendMode !== 'pass through';
    const dest = grouped ? Buffer.alloc(reserve(area.width * area.height) * 4) : target;
    await paintStack(layer.children, area, dest, reserve);
    if (!grouped) return;
    pixels = { ...area, data: dest };
    left = area.left;
    top = area.top;
  } else if (layer.right > left && layer.bottom > top) {
    reserve((layer.right - left) * (layer.bottom - top));
    pixels = getLayerImageData(layer);
  }
  if (!pixels) {
    if (layer.right > layer.left && layer.bottom > layer.top)
      throw new UnsupportedAppearance(`图层「${layer.name}」没有可读取的独立像素`);
    return;
  }
  const start = Math.max(left, area.left),
    end = Math.min(left + pixels.width, area.left + area.width);
  for (
    let y = Math.max(top, area.top);
    y < Math.min(top + pixels.height, area.top + area.height);
    y++
  ) {
    let src = ((y - top) * pixels.width + start - left) * 4;
    let dst = ((y - area.top) * area.width + start - area.left) * 4;
    for (let x = start; x < end; x++, src += 4, dst += 4) {
      const alpha = (pixels.data[src + 3] / 255) * opacity * (maskAlpha ? maskAlpha(x, y) : 1);
      if (!alpha) continue;
      if (atop) {
        if (target[dst + 3]) {
          for (let c = 0; c < 3; c++) {
            const b = target[dst + c],
              s = pixels.data[src + c];
            target[dst + c] = Math.round(b + alpha * ((blend ? blend(b, s) : s) - b));
          }
        }
        continue;
      }
      const behind = (target[dst + 3] / 255) * (1 - alpha),
        total = alpha + behind;
      for (let c = 0; c < 3; c++) {
        const b = target[dst + c],
          s = pixels.data[src + c];
        const color = blend ? s + (target[dst + 3] / 255) * (blend(b, s) - s) : s;
        target[dst + c] = Math.round((color * alpha + b * behind) / total);
      }
      target[dst + 3] = Math.round(total * 255);
    }
  }
}

// ag-psd lists siblings from bottom to top. A run of clipped siblings shares
// the nearest base's original alpha, including soft edges and pixel masks.
async function paintStack(nodes, area, target, reserve) {
  for (let i = 0; i < nodes.length;) {
    const base = nodes[i++];
    const firstClip = i;
    while (i < nodes.length && nodes[i].clipping) i++;
    if (base.clipping || !visible(base)) continue;
    if (firstClip === i) {
      await paint(base, area, target, reserve);
      continue;
    }
    const group = Buffer.alloc(reserve(area.width * area.height) * 4);
    await paint(base, area, group, reserve);
    for (let j = firstClip; j < i; j++) await paint(nodes[j], area, group, reserve, true);
    compositeGroup(group, target, blendChannels.get(base.blendMode));
  }
}

function compositeGroup(group, target, blend) {
  for (let p = 0; p < group.length; p += 4) {
    const alpha = group[p + 3] / 255;
    if (!alpha) continue;
    const behind = (target[p + 3] / 255) * (1 - alpha);
    for (let c = 0; c < 3; c++) {
      const b = target[p + c],
        s = group[p + c];
      const color = blend ? s + (target[p + 3] / 255) * (blend(b, s) - s) : s;
      target[p + c] = Math.round((color * alpha + b * behind) / (alpha + behind));
    }
    target[p + 3] = Math.round(255 * (alpha + behind));
  }
}

export async function psdSlices(nodes, board, budget, warnings) {
  const slices = [];
  function warn(layer, message) {
    layer.sliceWarning = message;
    warnings.push(`切图「${layer.name}」未生成独立 PNG：${message}。可在画板预览中查看。`);
  }
  async function scanSiblings(siblings, inheritedBases, parents) {
    let base;
    for (let i = 0; i < siblings.length; i++) {
      const layer = siblings[i];
      if (!layer.clipping) base = layer;
      const bases = layer.clipping ? [...inheritedBases, base] : inheritedBases;
      if (bases.some((b) => !b || !visible(b))) continue;
      await scan(layer, siblings, i, bases, parents);
    }
  }
  async function scan(layer, siblings, index, bases, parents) {
    if (!visible(layer)) return;
    if (/^-[le]-/i.test(layer.name)) throw Error(`请将旧切图标记改为 -h- 或 -s-：${layer.name}`);
    if (!/^-[hs]-/i.test(layer.name)) {
      if (layer.children) await scanSiblings(layer.children, bases, [...parents, layer]);
      return;
    }
    if (++budget.count > 500) throw Error('每次交付最多500张切图');
    if (!Number.isSafeInteger(layer.id) || layer.id <= 0)
      throw Error(`切图缺少 Photoshop 图层 ID：${layer.name}`);
    const framed = /^-s-/i.test(layer.name);
    if (layer.adjustment) return warn(layer, '单独的调整层需要下方图层提供像素');
    let bounds;
    if (framed) {
      const frames = layer.children?.filter((child) => guide.test(child.name));
      if (frames?.length !== 1) throw Error(`框选切图需且只能有一个 -slice- 矩形：${layer.name}`);
      bounds = extent(frames[0]);
    } else {
      // A texture in a clipping stack often extends beyond the artboard.
      // Only its intersection with every clipping base can contribute pixels.
      bounds = { ...extent(layer) };
      for (const limit of [
        ...bases.map(extent),
        {
          left: board.x,
          top: board.y,
          right: board.x + board.width,
          bottom: board.y + board.height
        }
      ]) {
        bounds.left = Math.max(bounds.left, limit.left);
        bounds.top = Math.max(bounds.top, limit.top);
        bounds.right = Math.min(bounds.right, limit.right);
        bounds.bottom = Math.min(bounds.bottom, limit.bottom);
      }
    }
    const w = bounds.right - bounds.left,
      h = bounds.bottom - bounds.top;
    const width = framed ? w : Math.ceil(w / 4) * 4,
      height = framed ? h : Math.ceil(h / 4) * 4;
    if (!(w > 0 && h > 0)) return warn(layer, '画板内没有可切出的像素范围');
    if (
      bounds.left < board.x ||
      bounds.top < board.y ||
      bounds.right > board.x + board.width ||
      bounds.bottom > board.y + board.height
    )
      throw Error(`切图为空或超出画板：${layer.name}`);
    const left = bounds.left - Math.floor((width - w) / 2),
      top = bounds.top - Math.floor((height - h) / 2);
    const data = Buffer.alloc(budget.reserve(width * height) * 4);
    const area = { left, top, width, height };
    try {
      await paint(layer, area, data, budget.reserve);
      if (!layer.clipping) {
        for (let j = index + 1; j < siblings.length && siblings[j].clipping; j++)
          await paint(siblings[j], area, data, budget.reserve, true);
      }
      for (const base of bases) {
        const silhouette = Buffer.alloc(budget.reserve(width * height) * 4);
        await paint(base, area, silhouette, budget.reserve);
        for (let p = 3; p < data.length; p += 4)
          data[p] = Math.round((data[p] * silhouette[p]) / 255);
      }
      for (const parent of parents) {
        const mask = await maskForLayer(parent, area, budget.reserve);
        const opacity = (parent.opacity ?? 1) * (parent.fillOpacity ?? 1);
        if (!mask && opacity === 1) continue;
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const p = (y * width + x) * 4 + 3;
            data[p] = Math.round(data[p] * opacity * (mask ? mask(left + x, top + y) : 1));
          }
      }
    } catch (error) {
      if (!(error instanceof UnsupportedAppearance)) throw error;
      warn(layer, error.message);
      return;
    }
    const name =
      layer.name
        .slice(3)
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
        .replace(/^\.+|\.+$/g, '_')
        .slice(0, 90) || 'slice';
    const bytes = await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer();
    slices.push({
      layerId: layer.id,
      name,
      path: `${board.id}/${name}_${layer.id}.png`,
      x: left - board.x,
      y: top - board.y,
      width,
      height,
      bytes
    });
  }
  await scanSiblings(nodes, [], []);
  return slices;
}
