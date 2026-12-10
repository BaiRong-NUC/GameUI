import { el } from '../shared/ui.js';

// Read only the pixel neighbourhood under the pointer, including on large PSB previews.
export function pixelLoupe(img, viewport) {
  const lens = el('div', null, 'pixel-loupe'),
    canvas = el('canvas'),
    value = el('output');
  canvas.width = canvas.height = 17;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  lens.append(canvas, el('i'), value);
  viewport.append(lens);
  lens.hidden = true;
  function sample(e) {
    const r = img.getBoundingClientRect(),
      host = viewport.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) * img.naturalWidth) / r.width),
      y = Math.floor(((e.clientY - r.top) * img.naturalHeight) / r.height);
    if (!img.naturalWidth || x < 0 || y < 0 || x >= img.naturalWidth || y >= img.naturalHeight) {
      lens.hidden = true;
      return;
    }
    ctx.clearRect(0, 0, 17, 17);
    ctx.drawImage(img, x - 8, y - 8, 17, 17, 0, 0, 17, 17);
    const [red, green, blue, alpha] = ctx.getImageData(8, 8, 1, 1).data;
    const hex = [red, green, blue, ...(alpha === 255 ? [] : [alpha])]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    value.textContent = `RGB ${red} ${green} ${blue}　#${hex}`;
    lens.hidden = false;
    lens.style.left = `${e.clientX - host.left}px`;
    lens.style.top = `${e.clientY - host.top}px`;
  }
  return {
    sample,
    hide() {
      lens.hidden = true;
    }
  };
}
