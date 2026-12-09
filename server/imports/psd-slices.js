import { openImage } from '../infra/image.js';

import { createHash } from 'node:crypto';
import { getLayerImageData, getLayerMaskImageData, getLayerRealMaskImageData } from 'ag-psd';
import { adjustmentChannel, blendChannels } from './psd-blending.js';
import { vectorAlpha } from './psd-vector-mask.js';
import { displayPng } from './psd-color.js';
import {
  layerStyles,
  needsBackdrop,
  renderStyles,
  styleMargin,
  UnsupportedAppearance
} from './psd-styles.js';

const visible = (layer) => !layer.hidden;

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

function pixelMask(layer, mask) {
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

async function maskForLayer(layer, area) {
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
  const raster = pixelMask(layer, mask);
  if (!vector || vector.disable || useStoredVector) return raster;
  if (layer.mask?.vectorMaskFeather)
    throw new UnsupportedAppearance(`图层「${layer.name}」的矢量蒙版使用了羽化`);
  const path = await vectorAlpha(vector, area);
  const density = layer.mask?.vectorMaskDensity ?? 1;
  return (x, y) => (raster ? raster(x, y) : 1) * (1 - density * (1 - path(x, y)));
}

// Render onto transparency so a slice never picks up the document background.
async function paint(layer, area, target, atop = false) {
  if (!visible(layer)) return;
  const blend = blendChannels.get(layer.blendMode);
  const styles = layerStyles(layer);
  if (styles.length) {
    if (layer.adjustment || layer.children)
      throw new UnsupportedAppearance(`图层「${layer.name}」的样式作用于合成结果`);
    const styled = Buffer.alloc(area.width * area.height * 4);
    await paint({ ...layer, effects: undefined, fillOpacity: 1, opacity: 1 }, area, styled);
    await renderStyles(styled, area, layer, styles, area.light);
    compositeGroup(styled, target, blend, atop);
    return;
  }
  if (!blend && ![undefined, 'normal', 'pass through'].includes(layer.blendMode))
    throw new UnsupportedAppearance(`图层「${layer.name}」使用了 ${layer.blendMode} 混合模式`);
  const maskAlpha = await maskForLayer(layer, area);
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
        const midrange =
          (Math.min(target[p], target[p + 1], target[p + 2]) +
            Math.max(target[p], target[p + 1], target[p + 2])) /
          2;
        const luminance = 0.299 * target[p] + 0.587 * target[p + 1] + 0.114 * target[p + 2];
        for (let c = 0; c < 3; c++) {
          const current = target[p + c],
            adjusted = adjust(current, c, luminance, midrange);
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
    const dest = grouped ? Buffer.alloc(area.width * area.height * 4) : target;
    await paintStack(layer.children, area, dest);
    if (!grouped) return;
    pixels = { ...area, data: dest };
    left = area.left;
    top = area.top;
  } else if (layer.right > left && layer.bottom > top) {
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
async function paintStack(nodes, area, target) {
  for (let i = 0; i < nodes.length;) {
    const base = nodes[i++];
    const firstClip = i;
    while (i < nodes.length && nodes[i].clipping) i++;
    if (base.clipping || !visible(base)) continue;
    if (firstClip === i) {
      await paint(base, area, target);
      continue;
    }
    const group = Buffer.alloc(area.width * area.height * 4);
    await paint(base, area, group);
    for (let j = firstClip; j < i; j++) await paint(nodes[j], area, group, true);
    compositeGroup(group, target, blendChannels.get(base.blendMode));
  }
}

function compositeGroup(group, target, blend, atop = false) {
  for (let p = 0; p < group.length; p += 4) {
    const alpha = group[p + 3] / 255;
    if (!alpha || (atop && !target[p + 3])) continue;
    if (atop) {
      for (let c = 0; c < 3; c++) {
        const b = target[p + c],
          s = group[p + c];
        target[p + c] = Math.round(b + alpha * ((blend ? blend(b, s) : s) - b));
      }
      continue;
    }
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

function onlyVisibleContent(nodes) {
  const leaves = [];
  function visit(layers) {
    for (const layer of layers) {
      if (leaves.length > 1) return;
      if (!visible(layer) || layer.adjustment) continue;
      if (layer.children) visit(layer.children);
      else if (layer.right > layer.left && layer.bottom > layer.top) leaves.push(layer);
    }
  }
  visit(nodes);
  return leaves.length === 1 ? leaves[0] : null;
}

function opaqueBounds(data, area, bounds) {
  let left = bounds.right,
    top = bounds.bottom,
    right = bounds.left,
    bottom = bounds.top;
  for (let y = bounds.top; y < bounds.bottom; y++) {
    for (let x = bounds.left; x < bounds.right; x++) {
      if (!data[((y - area.top) * area.width + x - area.left) * 4 + 3]) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = y + 1;
    }
  }
  if (bottom <= top) return { left: bounds.left, top: bounds.top, width: 1, height: 1 };
  return { left, top, width: right - left, height: bottom - top };
}

async function savedSubject(preview, board) {
  const alpha = await openImage(preview).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  if (!alpha.includes(0)) return null;
  let left = board.width,
    top = board.height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < board.height; y++) {
    for (let x = 0; x < board.width; x++) {
      if (!alpha[y * board.width + x]) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = y;
    }
  }
  if (right < left) return null;
  const area = { left, top, width: right - left + 1, height: bottom - top + 1 };
  return { ...area, bytes: await openImage(preview).extract(area).png().toBuffer() };
}

export async function psdSlices(nodes, board, warnings, profile, isolatedPreview, light, onLayer) {
  const slices = [];
  const subject = isolatedPreview && onlyVisibleContent(nodes);
  function warn(layer, message) {
    layer.sliceWarning = message;
    warnings.push(`切图「${layer.name}」未生成独立 PNG：${message}。可在画板预览中查看。`);
  }
  async function scanSiblings(siblings, inheritedBases, parents, parentKey) {
    let base;
    const anonymousNames = new Map();
    for (let i = 0; i < siblings.length; i++) {
      const layer = siblings[i];
      let key = layer.id;
      if (!Number.isSafeInteger(key) || key <= 0) {
        // When a PSD lacks IDs, unrelated layer insertions must not renumber its slices.
        const occurrence = (anonymousNames.get(layer.name) ?? 0) + 1;
        anonymousNames.set(layer.name, occurrence);
        const identity = JSON.stringify([board.id, parentKey, layer.name, occurrence]);
        key = 'auto-' + createHash('sha256').update(identity).digest('hex').slice(0, 32);
      }
      if (!layer.clipping) base = layer;
      const bases = layer.clipping ? [...inheritedBases, base] : inheritedBases;
      if (bases.some((b) => !b)) continue;
      await scan(layer, siblings, i, bases, parents, key);
      onLayer?.();
    }
  }
  async function scan(layer, siblings, index, bases, parents, sliceKey) {
    const hidden =
      board.hidden || layer.hidden || parents.some((p) => p.hidden) || bases.some((b) => b.hidden);
    if (layer.children) {
      await scanSiblings(layer.children, bases, [...parents, layer], sliceKey);
      return;
    }
    if (layer.adjustment) {
      if (!layer.coveredBySlice) warn(layer, '调整层的外观依赖下方图层');
      return;
    }
    // A clipping texture may extend past its base or its artboard.
    const bounds = {
      left: board.x,
      top: board.y,
      right: board.x + board.width,
      bottom: board.y + board.height
    };
    let styles, styleError;
    try {
      styles = layerStyles(layer);
    } catch (error) {
      if (!(error instanceof UnsupportedAppearance)) throw error;
      styleError = error;
    }
    const margin = styleMargin(styles ?? []);
    const styledBounds = {
      left: layer.left - margin,
      top: layer.top - margin,
      right: layer.right + margin,
      bottom: layer.bottom + margin
    };
    for (const limit of [styledBounds, ...bases.map(extent)]) {
      bounds.left = Math.max(bounds.left, limit.left);
      bounds.top = Math.max(bounds.top, limit.top);
      bounds.right = Math.min(bounds.right, limit.right);
      bounds.bottom = Math.min(bounds.bottom, limit.bottom);
    }
    let { left, top } = bounds;
    let width = bounds.right - left,
      height = bounds.bottom - top;
    if (!(width > 0 && height > 0)) return;
    let data, bytes;
    // Render the halo before cropping at an artboard or clipping-base boundary.
    const area = {
      left: Math.max(styledBounds.left, left - margin),
      top: Math.max(styledBounds.top, top - margin),
      light
    };
    area.width = Math.min(styledBounds.right, bounds.right + margin) - area.left;
    area.height = Math.min(styledBounds.bottom, bounds.bottom + margin) - area.top;
    try {
      if (styleError) throw styleError;
      // Group effects composite sibling pixels together. A child PNG contains its own
      // appearance, while the saved board retains the effect on the whole group.
      const styledParent = parents.find(
        (p) =>
          p.effects &&
          !p.effects.disabled &&
          Object.entries(p.effects).some(
            ([key, values]) =>
              !['disabled', 'scale'].includes(key) &&
              [].concat(values).some((effect) => effect && effect.enabled !== false)
          )
      );

      // An isolated Photoshop composite already contains the original renderer's pixels.
      if ((styles.length || styledParent) && layer === subject) {
        const saved = await savedSubject(isolatedPreview, board);
        if (saved) ({ left, top, width, height, bytes } = saved);
      }
      if (!bytes) {
        if (styledParent)
          layer.sliceWarning = `独立 PNG 保留本层外观。组「${styledParent.name}」的整体样式可在画板预览中查看。`;
        data = Buffer.alloc(area.width * area.height * 4);
        const content = styles.length
          ? { ...layer, effects: undefined, opacity: 1, fillOpacity: 1 }
          : layer;
        await paint(layer.hidden ? { ...content, hidden: false } : content, area, data);
        if (!layer.clipping) {
          for (let j = index + 1; j < siblings.length && siblings[j].clipping; j++)
            await paint(siblings[j], area, data, true);
        }
        if (styles.length) await renderStyles(data, area, layer, styles, light);
        for (const base of bases) {
          const silhouette = Buffer.alloc(area.width * area.height * 4);
          await paint({ ...base, effects: undefined, hidden: false }, area, silhouette);
          for (let p = 3; p < data.length; p += 4)
            data[p] = Math.round((data[p] * silhouette[p]) / 255);
        }
        for (const parent of parents) {
          const mask = await maskForLayer(parent, area);
          const opacity = (parent.opacity ?? 1) * (parent.fillOpacity ?? 1);
          if (!mask && opacity === 1) continue;
          for (let y = 0; y < area.height; y++)
            for (let x = 0; x < area.width; x++) {
              const p = (y * area.width + x) * 4 + 3;
              data[p] = Math.round(
                data[p] * opacity * (mask ? mask(area.left + x, area.top + y) : 1)
              );
            }
        }
        if (styles.length) {
          const rect = opaqueBounds(data, area, bounds);
          left = rect.left;
          top = rect.top;
          width = rect.width;
          height = rect.height;
          const cropped = openImage(data, {
            raw: { width: area.width, height: area.height, channels: 4 }
          }).extract({ left: left - area.left, top: top - area.top, width, height });
          bytes = await displayPng(cropped, profile);
        }
      }
    } catch (error) {
      if (!(error instanceof UnsupportedAppearance)) throw error;
      const saved = layer === subject ? await savedSubject(isolatedPreview, board) : null;
      if (!saved) {
        warn(layer, error.message);
        return;
      }
      ({ left, top, width, height, bytes } = saved);
    }
    const name =
      (layer.name || '未命名')
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
        .replace(/^\.+|\.+$/g, '_')
        .slice(0, 90) || 'slice';
    bytes ??= await displayPng(openImage(data, { raw: { width, height, channels: 4 } }), profile);
    if (
      styles?.length &&
      (needsBackdrop(styles) ||
        (!layer.clipping && layer.blendMode && layer.blendMode !== 'normal'))
    ) {
      layer.sliceWarning = '已生成透明 PNG，此图层的混合效果会随下方背景变化';
      warnings.push(`切图「${layer.name}」：${layer.sliceWarning}。`);
    }
    layer.sliceKey = String(sliceKey);
    // The base PNG already contains its clipping stack. Keep separate textures in
    // the asset library, but do not draw these pixels twice in the Unity layout.
    if (!layer.clipping) {
      for (let j = index + 1; j < siblings.length && siblings[j].clipping; j++)
        siblings[j].coveredBySlice = true;
    }
    slices.push({
      ...(hidden && { hidden: true }),
      layerId: sliceKey,
      name,
      path: `${board.id}/${name}_${sliceKey}.png`,
      x: left - board.x,
      y: top - board.y,
      width,
      height,
      bytes
    });
  }
  await scanSiblings(nodes, [], [], null);
  return slices;
}
