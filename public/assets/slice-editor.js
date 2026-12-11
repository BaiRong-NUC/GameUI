import { api, button, el, field, form, image, input } from '../shared/ui.js';
import { assetUrl } from './asset-info.js';
import { deliverySlices } from '../shared/delivery-slices.js';

export function centerGuides(container, rect, bounds, center) {
  const guides = el('div', null, 'center-guides');
  guides.setAttribute('aria-hidden', 'true');
  guides.style.setProperty('--center-x', `${(100 * (bounds.x + center.x)) / rect.width}%`);
  guides.style.setProperty('--center-y', `${(100 * (bounds.y + center.y)) / rect.height}%`);
  guides.style.setProperty('--left', `${(100 * bounds.x) / rect.width}%`);
  guides.style.setProperty('--right', `${(100 * (bounds.x + bounds.width)) / rect.width}%`);
  guides.style.setProperty('--top', `${(100 * bounds.y) / rect.height}%`);
  guides.style.setProperty('--bottom', `${(100 * (bounds.y + bounds.height)) / rect.height}%`);
  for (const side of ['top', 'right', 'bottom', 'left'])
    guides.append(el('i', null, `guide-${side}`));
  container.append(guides);
  return guides;
}

export function sliceEditor(row, item, saved, onPreview) {
  const body = el('section', null, 'slice-editor');
  body.append(el('h4', `编辑切图 · ${item.name}`));
  const stage = el('div', null, 'slice-stage');
  const canvas = el('div', null, 'slice-canvas');
  const img = image(
    assetUrl(
      row.id,
      item.id,
      item.hidden ||
        (item.kind === 'slice' && !deliverySlices(row.items).some((s) => s.id === item.id))
        ? 'preview'
        : 'file'
    ) + `?v=${item.version}`,
    item.name
  );
  const pixels = el('div', null, 'slice-pixels');
  pixels.append(img);
  const crosshair = el('div', null, 'slice-crosshair');
  crosshair.setAttribute('aria-hidden', 'true');
  crosshair.append(el('i', null, 'crosshair-horizontal'), el('i', null, 'crosshair-vertical'));
  canvas.append(pixels, crosshair);
  stage.append(canvas);
  const hint = el('p', null, 'muted');
  const preview = el('div', null, 'slice-editor-preview');
  preview.append(stage, hint);
  function number(name, value, min, step) {
    const node = input(name, 'number', value);
    Object.assign(node, { min, step, required: true });
    return node;
  }
  const width = number('width', item.width, 1, 1),
    height = number('height', item.height, 1, 1);
  const x = number('x', item.center?.x ?? item.width / 2, 0, 'any'),
    y = number('y', item.center?.y ?? item.height / 2, 0, 'any');
  let anchor =
    item.center && (item.center.x !== item.width / 2 || item.center.y !== item.height / 2)
      ? item.center
      : null;
  function paint(resized = false) {
    const w = width.valueAsNumber,
      h = height.valueAsNumber;
    if (![w, h].every((v) => Number.isSafeInteger(v) && v > 0)) return;
    const dx = Math.trunc((w - item.width) / 2),
      dy = Math.trunc((h - item.height) / 2);
    if (resized) {
      x.value = anchor ? Math.min(w, Math.max(0, anchor.x + dx)) : w / 2;
      y.value = anchor ? Math.min(h, Math.max(0, anchor.y + dy)) : h / 2;
    }
    x.max = w;
    y.max = h;
    canvas.style.width = `min(100%, ${(110 * w) / h}px)`;
    canvas.style.aspectRatio = `${w} / ${h}`;
    Object.assign(img.style, {
      width: `${(100 * item.width) / w}%`,
      height: `${(100 * item.height) / h}%`,
      left: `${(100 * dx) / w}%`,
      top: `${(100 * dy) / h}%`
    });
    crosshair.hidden = !x.validity.valid || !y.validity.valid;
    if (!crosshair.hidden) {
      const size = { width: w, height: h };
      const center = { x: x.valueAsNumber, y: y.valueAsNumber };
      crosshair.style.setProperty('--center-x', `${(100 * center.x) / w}%`);
      crosshair.style.setProperty('--center-y', `${(100 * center.y) / h}%`);
      onPreview({ ...size, x: item.x - dx, y: item.y - dy }, center);
    }
    hint.textContent =
      !x.validity.valid || !y.validity.valid
        ? '原中心点超出新画布，请拖动预览重新定位。'
        : w < item.width || h < item.height
          ? '缩小画布会裁去边界外的像素。点击或拖动预览可设置中心点。'
          : '点击或拖动预览可设置中心点，坐标从左上角起算。';
  }
  function changeCenter() {
    if (x.validity.valid && y.validity.valid)
      anchor = {
        x: x.valueAsNumber - Math.trunc((width.valueAsNumber - item.width) / 2),
        y: y.valueAsNumber - Math.trunc((height.valueAsNumber - item.height) / 2)
      };
    paint();
  }
  width.oninput = height.oninput = () => paint(true);
  x.oninput = y.oninput = changeCenter;
  function moveCenter(event) {
    const rect = canvas.getBoundingClientRect();
    const pixel = (fraction, size) => Math.round(Math.max(0, Math.min(1, fraction)) * size);
    x.value = pixel((event.clientX - rect.left) / rect.width, width.valueAsNumber);
    y.value = pixel((event.clientY - rect.top) / rect.height, height.valueAsNumber);
    changeCenter();
  }
  canvas.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0 || !width.validity.valid || !height.validity.valid)
      return;
    canvas.setPointerCapture(event.pointerId);
    moveCenter(event);
  };
  canvas.onpointermove = canvas.onpointerup = (event) => {
    if (canvas.hasPointerCapture(event.pointerId)) moveCenter(event);
  };
  const fields = el('div', null, 'slice-fields');
  fields.append(
    field('画布宽度（px）', width),
    field('画布高度（px）', height),
    field('中心点 X（px）', x),
    field('中心点 Y（px）', y)
  );
  const reset = button('恢复几何中心', () => {
    anchor = null;
    paint(true);
  });
  form(
    body,
    row.confirmed ? '保存为新草稿' : '保存切图',
    async () => {
      const result = await api(`/releases/${row.id}/assets/${item.id}/canvas`, {
        width: width.valueAsNumber,
        height: height.valueAsNumber,
        center: { x: x.valueAsNumber, y: y.valueAsNumber },
        revision: row.revision,
        confirmed: !!row.confirmed
      });
      await saved(result, body.isConnected ? result.sliceId : undefined);
    },
    '正在保存…'
  )(fields, preview, reset);
  paint();
  return body;
}
