// Gear rolling hash. A byte insertion shifts offsets but later boundaries can resynchronize.
export const max = 131072;
const min = 8192;
const gear = new Uint32Array(256);
let seed = 0x9e3779b9;
for (let i = 0; i < gear.length; i++) {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  gear[i] = seed;
}

export function* chunks(buffer) {
  for (let start = 0; start < buffer.length;) {
    const limit = Math.min(start + max, buffer.length);
    let end = Math.min(start + min, limit),
      rolling = 0;
    while (end < limit) {
      rolling = (rolling << 1) + gear[buffer[end++]];
      if ((rolling & 0x7fff) === 0) break;
    }
    yield buffer.subarray(start, end);
    start = end;
  }
}
