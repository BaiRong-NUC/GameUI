import { openImage } from '../infra/image.js';
export async function canvasPng(input, item, width, height) {
  const dx = Math.trunc((width - item.width) / 2),
    dy = Math.trunc((height - item.height) / 2);
  if (width !== item.width || height !== item.height) {
    let pipeline = openImage(input).ensureAlpha();
    if (width < item.width || height < item.height)
      pipeline = pipeline.extract({
        left: Math.max(0, -dx),
        top: Math.max(0, -dy),
        width: Math.min(width, item.width),
        height: Math.min(height, item.height)
      });
    if (width > item.width || height > item.height)
      pipeline = pipeline.extend({
        left: Math.max(0, dx),
        right: Math.max(0, width - item.width - dx),
        top: Math.max(0, dy),
        bottom: Math.max(0, height - item.height - dy),
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      });
    return pipeline.png().toBuffer();
  }
}
