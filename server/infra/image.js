import sharp from 'sharp';

export function openImage(input, options) {
  return sharp(input, { limitInputPixels: false, ...options });
}

export function imagePreview(input, thumbnail = false) {
  const size = thumbnail ? 480 : 1680;
  return openImage(input)
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .webp({ lossless: true })
    .toBuffer();
}
