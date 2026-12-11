import { el } from '../shared/ui.js';
import { actionMenu } from '../shared/action-menu.js';
import { reviewColor, reviewEffects } from './review-effects.js';
import { reviewTextRuns } from './review-text.js';

const formats = ['HEX', 'AHEX', 'HEXA', 'RGBA', 'HSLA'];
const percent = (n) => `${Number((n * 100).toFixed(2))}%`;
const formatFor = new WeakMap();
let menuId = 0;

function colorFormats({ r, g, b, a }) {
  const byte = (n) => Math.round(n).toString(16).padStart(2, '0').toUpperCase();
  const hex = [r, g, b].map(byte).join('');
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    delta = max - min;
  const l = (max + min) / 510;
  const s = delta ? delta / (255 * (1 - Math.abs(2 * l - 1))) : 0;
  let h = 0;
  if (delta) {
    const sector =
      max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
    h = (Math.round(sector * 60) + 360) % 360;
  }
  const alpha = Number(a.toFixed(3));
  return {
    HEX: `#${hex}`,
    AHEX: `#${byte(a * 255)}${hex}`,
    HEXA: `#${hex}${byte(a * 255)}`,
    RGBA: `${r}, ${g}, ${b}, ${alpha}`,
    HSLA: `${h}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%, ${alpha}`
  };
}

function section(parent, title) {
  const box = el('section', null, 'review-style-section');
  const list = el('dl', null, 'review-props');
  box.append(el('h3', title), list);
  parent.append(box);
  return list;
}
function field(list, label, value) {
  if (value == null || value === '') return;
  const cell = el('dd');
  cell.append(value);
  list.append(el('dt', label), cell);
}
function pair(list, label, values, hints) {
  const cell = el('dd', null, 'review-style-pair');
  values.forEach((value, index) => {
    const column = el('div');
    column.append(el('span', value));
    if (hints) column.append(el('small', hints[index]));
    cell.append(column);
  });
  list.append(el('dt', label), cell);
}

export function renderStyle(details, item, isLayer, length, platformKey, layerPicker) {
  const style = reviewEffects(item);
  const rows = [];
  function colorRow(list, color, label = '颜色') {
    if (!color) return;
    const values = colorFormats(color);
    const term = el('dt', label, 'review-style-sr');
    const cell = el('dd', null, 'review-style-color');
    const trigger = el('button', null, 'review-color-trigger');
    trigger.type = 'button';
    const swatch = el('i');
    swatch.style.backgroundColor = `rgba(${values.RGBA})`;
    const leading = el('span', null, 'review-color-swatch');
    leading.append(swatch, el('i', null, 'review-color-chevron'));
    const code = el('span'),
      opacity = el('span', percent(color.a));
    const display = el('span', null, 'review-color-value');
    display.append(code, opacity);
    trigger.append(leading, display);
    const menu = actionMenu(trigger, `review-color-${++menuId}`);
    menu.classList.add('review-color-menu');
    menu.addEventListener('beforetoggle', (e) => {
      if (e.newState === 'open') menu.style.width = `${trigger.getBoundingClientRect().width}px`;
    });
    const caption = el('small');
    const buttons = formats.map((f) => {
      const option = el('button');
      option.type = 'button';
      option.append(el('span', f), el('span', values[f]));
      option.onclick = () => {
        formatFor.set(details, f);
        rows.forEach((update) => update(f));
        menu.hidePopover();
        trigger.focus({ preventScroll: true });
      };
      menu.append(option);
      return option;
    });
    function update(f) {
      caption.textContent = f;
      code.textContent = values[f];
      opacity.hidden = f !== 'HEX';
      trigger.setAttribute('aria-label', `${label} ${f} ${values[f]}，选择颜色格式`);
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(formats[i] === f)));
    }
    rows.push(update);
    update(formatFor.get(details) || 'HEX');
    cell.append(trigger, caption, menu);
    list.append(term, cell);
  }
  const base = section(details, '样式信息');
  field(base, item.type === 'group' ? '组' : '图层', layerPicker ?? item.name);
  pair(base, '位置', [length(item.x), length(item.y)]);
  pair(base, '大小', [length(item.width), length(item.height)]);
  if (isLayer || Number.isFinite(item.opacity))
    field(base, '不透明度', `${(style.opacity * 100).toFixed(2)}%`);
  if (style.radii) {
    const [tl, tr, br, bl] = style.radii.map(length);
    pair(base, '圆角', [tl, tr, bl, br]);
    const corners = base.lastElementChild;
    corners.classList.add('review-style-corners');
    ['左上', '右上', '左下', '右下'].forEach((name, i) => (corners.children[i].title = name));
  }
  const runs = typeof item.text === 'string' ? reviewTextRuns(item) : [];
  const list = runs.length ? section(details, '文本') : null;
  function textContent(value) {
    const content = el('span', value.replace(/\r\n?/g, '\n'), 'review-text-content');
    field(list, '内容', content);
  }
  if (runs.length > 1) textContent(item.text);
  for (const run of runs) {
    const content = item.text.slice(run.from, run.to);
    if (runs.length > 1) {
      const excerpt = el('dt', `“ ${content.trim()} ”`, 'review-text-excerpt');
      list.append(excerpt, el('dd', null, 'review-style-sr'));
    }
    const font = run.font || item.font;
    // Adobe's CJK display family differs from the PostScript identifier used by UIFont.
    const adobeFamily = font?.match(/^(Adobe)([A-Z][a-z]+)(Std|Pro)(?:-[A-Za-z]+)?$/);
    field(list, '字体', adobeFamily ? adobeFamily.slice(1).join(' ') : font);
    const weight =
      run.fontStyle ||
      item.fontStyle ||
      (!adobeFamily &&
        font?.match(
          /-(Thin|ExtraLight|Light|Regular|Medium|SemiBold|Bold|ExtraBold|Black|Heavy|Italic|BoldItalic)$/i
        )?.[1]);
    if (weight) field(list, '字重', weight);
    const align = run.alignment || item.alignment;
    const horizontal =
      {
        left: '左对齐',
        center: '居中对齐',
        right: '右对齐',
        justifyAll: '两端对齐',
        justify: '两端对齐'
      }[align] || align;
    const vertical = run.verticalAlignment ?? item.verticalAlignment;
    const iosDefault = vertical == null && platformKey === 'ios';
    const verticalText =
      {
        0: '顶部对齐',
        1: '垂直居中对齐',
        2: '底部对齐',
        top: '顶部对齐',
        middle: '垂直居中对齐',
        center: '垂直居中对齐',
        bottom: '底部对齐'
      }[vertical] ??
      vertical ??
      (iosDefault ? '垂直居中对齐' : null);
    if (horizontal || verticalText != null) {
      const values = [horizontal, verticalText].filter((value) => value != null && value !== '');
      pair(list, horizontal ? '对齐' : '垂直对齐', values);
      const alignment = list.lastElementChild;
      alignment.classList.add('review-style-alignment');
      if (iosDefault) alignment.lastElementChild.title = '垂直居中取自 UILabel 默认预览';
    }
    colorRow(
      list,
      reviewColor(
        run.color || item.color,
        Number.isFinite(item.fillOpacity) ? item.fillOpacity : 1
      ),
      '文字颜色'
    );
    const size = run.fontSize ?? item.fontSize;
    if (Number.isFinite(size)) field(list, '字号', length(size));
    const tracking = run.tracking ?? item.tracking;
    pair(
      list,
      '空间',
      [Number.isFinite(tracking) ? `${Number((tracking / 10).toFixed(2))}%` : '0%'],
      ['字间距']
    );
    const leading = run.leading ?? item.leading;
    const autoLeading = run.autoLeading ?? (run.leading == null && item.autoLeading);
    field(list, '行高', !autoLeading && Number.isFinite(leading) ? length(leading) : 'normal');
    textContent(content);
  }
  let extra;
  function photoshopDetails() {
    if (!extra) {
      extra = el('details', null, 'review-photoshop-details');
      extra.append(el('summary', 'Photoshop 效果参数'));
    }
    return extra;
  }
  for (const fill of style.fills) {
    if (fill.kind === 'color') {
      colorRow(section(details, '颜色'), fill.color);
    } else {
      const colors = section(details, '颜色');
      for (const stop of fill.stops) colorRow(colors, stop.color, '色标颜色');
      const list = section(photoshopDetails(), fill.source === 'fill' ? '渐变' : '渐变叠加');
      const types = {
        linear: '线性',
        radial: '径向',
        angle: '角度',
        reflected: '对称',
        diamond: '菱形'
      };
      field(list, '类型', types[fill.type] || fill.type);
      field(list, '角度', `${fill.angle}°`);
      if (fill.reverse) field(list, '反向', '是');
      if (fill.scale !== 1) field(list, '缩放', percent(fill.scale));
      field(list, '色标位置', fill.stops.map((stop) => percent(stop.position)).join(' / '));
    }
  }
  for (const stroke of style.strokes) {
    const list = section(
      details,
      { inside: '内边框', center: '居中描边', outside: '外边框' }[stroke.position] || '描边'
    );
    field(list, '粗细', length(stroke.width));
    colorRow(list, stroke.color, '描边颜色');
  }
  for (const shadow of style.shadows) {
    const list = section(details, shadow.inset ? '内阴影' : '外阴影');
    pair(list, 'Offset', [length(shadow.x), length(shadow.y)], ['X', 'Y']);
    pair(list, 'Effect', [length(shadow.blur), length(shadow.spread)], ['blur', 'spread']);
    colorRow(list, shadow.color, '阴影颜色');
  }
  for (const effect of style.other) {
    const list = section(photoshopDetails(), effect.name);
    if (effect.size !== undefined) field(list, '大小', length(effect.size));
    colorRow(list, effect.color);
    colorRow(list, effect.highlight, '高光颜色');
    colorRow(list, effect.shade, '阴影颜色');
  }
  if (extra) details.append(extra);
}
