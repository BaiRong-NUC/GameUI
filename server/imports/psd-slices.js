import sharp from 'sharp';

import { getLayerImageData, getLayerMaskImageData } from 'ag-psd';

const guide = /^-slice-/i;
const visible = (layer) => !layer.hidden && !guide.test(layer.name) && !/^-x-/i.test(layer.name);

function extent(layer) {
  if (!layer.children) return layer;
  const bounds = layer.children
    .filter(visible)
    .map(extent)
    .filter((b) => b.right > b.left && b.bottom > b.top);
  return {
    left: Math.min(...bounds.map((b) => b.left)),
    top: Math.min(...bounds.map((b) => b.top)),
    right: Math.max(...bounds.map((b) => b.right)),
    bottom: Math.max(...bounds.map((b) => b.bottom))
  };
}

function pixelMask(layer, reserve) {
  const mask = layer.mask;
  if (!mask || mask.disabled) return null;
  if (mask.userMaskFeather || mask.positionRelativeToLayer || mask.fromVectorData)
    throw Error(`切图「${layer.name}」的蒙版需要先在 PSD 副本中应用后再上传`);
  const { left, top, right, bottom, defaultColor, userMaskDensity = 1 } = mask;
  const width = right - left,
    height = bottom - top;
  let pixels;
  if (width && height) {
    reserve(width * height);
    pixels = getLayerMaskImageData(layer);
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

// Composite only the marked subtree onto transparent pixels. The document preview
// includes backgrounds, siblings and frame guides and cannot supply a slice's alpha.
function paint(layer, area, target, reserve) {
  if (!visible(layer)) return;
  if (
    layer.realMask ||
    (layer.vectorMask && !layer.vectorMask.disable) ||
    (layer.effects && !layer.effects.disabled) ||
    layer.adjustment ||
    layer.clipping ||
    ![undefined, 'normal', 'pass through'].includes(layer.blendMode)
  )
    throw Error(
      `切图「${layer.name}」含复杂蒙版、效果或特殊混合，请在 PSD 副本中将该切图合并为普通像素层后再上传`
    );
  const maskAlpha = pixelMask(layer, reserve);
  let pixels,
    left = layer.left,
    top = layer.top;
  const opacity = (layer.opacity ?? 1) * (layer.fillOpacity ?? 1);
  if (layer.children) {
    const grouped = opacity !== 1 || maskAlpha !== null;
    const dest = grouped ? Buffer.alloc(reserve(area.width * area.height) * 4) : target;
    for (const child of layer.children) paint(child, area, dest, reserve);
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
      throw Error(`缺少图层像素：${layer.name}`);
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
      const behind = (target[dst + 3] / 255) * (1 - alpha),
        total = alpha + behind;
      for (let c = 0; c < 3; c++)
        target[dst + c] = Math.round(
          (pixels.data[src + c] * alpha + target[dst + c] * behind) / total
        );
      target[dst + 3] = Math.round(total * 255);
    }
  }
}

export async function psdSlices(nodes, board, budget) {
  const slices = [];
  async function scan(layer) {
    if (!visible(layer)) return;
    if (/^-[le]-/i.test(layer.name)) throw Error(`请将旧切图标记改为 -h- 或 -s-：${layer.name}`);
    if (!/^-[hs]-/i.test(layer.name)) {
      for (const child of layer.children || []) await scan(child);
      return;
    }
    if (++budget.count > 500) throw Error('每次交付最多500张切图');
    if (!Number.isSafeInteger(layer.id) || layer.id <= 0)
      throw Error(`切图缺少 Photoshop 图层 ID：${layer.name}`);
    const framed = /^-s-/i.test(layer.name);
    let bounds;
    if (framed) {
      const frames = layer.children?.filter((child) => guide.test(child.name));
      if (frames?.length !== 1) throw Error(`框选切图需且只能有一个 -slice- 矩形：${layer.name}`);
      bounds = extent(frames[0]);
    } else bounds = extent(layer);
    const w = bounds.right - bounds.left,
      h = bounds.bottom - bounds.top;
    const width = framed ? w : Math.ceil(w / 4) * 4,
      height = framed ? h : Math.ceil(h / 4) * 4;
    if (
      !(w > 0 && h > 0) ||
      bounds.left < board.x ||
      bounds.top < board.y ||
      bounds.right > board.x + board.width ||
      bounds.bottom > board.y + board.height
    )
      throw Error(`切图为空或超出画板：${layer.name}`);
    const left = bounds.left - Math.floor((width - w) / 2),
      top = bounds.top - Math.floor((height - h) / 2);
    const data = Buffer.alloc(budget.reserve(width * height) * 4);
    paint(layer, { left, top, width, height }, data, budget.reserve);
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
  for (const layer of nodes) await scan(layer);
  return slices;
}
