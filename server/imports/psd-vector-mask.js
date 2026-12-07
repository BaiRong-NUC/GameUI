import sharp from 'sharp';

// ag-psd expands normalized PSD knots to document coordinates. Rasterize only
// the slice rectangle so an offset artboard uses the same mask as the full PSD.
export async function vectorAlpha(mask, area, reserve) {
  const size = area.width * area.height;
  const result = Buffer.alloc(reserve(size), mask.fillStartsWithAllPixels ? 255 : 0);
  for (const path of mask.paths) {
    if (!path.knots.length) continue;
    const knots = path.knots.map((k) => k.points);
    if (knots.some((p) => p.length !== 6 || !p.every(Number.isFinite)))
      throw Error('矢量蒙版的路径坐标无效');
    const first = knots[0];
    const commands = [`M ${first[2]} ${first[3]}`];
    for (let i = 0; i < knots.length; i++) {
      const a = knots[i],
        b = knots[(i + 1) % knots.length];
      commands.push(`C ${a[4]} ${a[5]} ${b[0]} ${b[1]} ${b[2]} ${b[3]}`);
    }
    const rule = path.fillRule === 'non-zero' ? 'nonzero' : 'evenodd';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${area.width}" height="${area.height}" viewBox="${area.left} ${area.top} ${area.width} ${area.height}"><path fill-rule="${rule}" d="${commands.join(' ')} Z"/></svg>`;
    reserve(size);
    const coverage = await sharp(Buffer.from(svg))
      .ensureAlpha()
      .extractChannel('alpha')
      .raw()
      .toBuffer();
    for (let p = 0; p < result.length; p++) {
      const a = result[p],
        b = coverage[p],
        overlap = (a * b) / 255;
      switch (path.operation) {
        case 'subtract':
          result[p] = Math.round(a - overlap);
          break;
        case 'intersect':
          result[p] = Math.round(overlap);
          break;
        case 'combine':
          result[p] = Math.round(a + b - overlap);
          break;
        default:
          result[p] = Math.round(a + b - 2 * overlap);
          break;
      }
    }
  }
  return (x, y) => {
    const value = result[(y - area.top) * area.width + x - area.left] / 255;
    return mask.invert ? 1 - value : value;
  };
}
