import { crc32, deflateSync } from 'node:zlib';
import { openImage } from '../infra/image.js';

// The PSD decoder returns document-space RGB. Supply its embedded ICC profile
// as a PNG iCCP chunk before libvips converts those samples to display sRGB.
export function profileChunk(profile) {
  if (!profile?.length) return null;
  const data = Buffer.concat([Buffer.from('iCCPPhotoshop\0\0'), deflateSync(profile)]);
  const chunk = Buffer.alloc(data.length + 8);
  chunk.writeUInt32BE(data.length - 4);
  data.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(data), 4 + data.length);
  return chunk;
}

export async function displayPng(image, profile) {
  const png = await image.png().toBuffer();
  if (!profile) return png;
  // Eight-byte signature plus the mandatory 25-byte IHDR chunk.
  const tagged = Buffer.concat([png.subarray(0, 33), profile, png.subarray(33)]);
  return openImage(tagged).withIccProfile('srgb').png().toBuffer();
}
