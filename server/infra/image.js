import sharp from 'sharp';

export function openImage(input, options) {
  return sharp(input, { limitInputPixels: false, ...options });
}
