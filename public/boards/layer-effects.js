import { el } from '../shared/ui.js';

const names = {
  dropShadow: '投影',
  innerShadow: '内阴影',
  outerGlow: '外发光',
  innerGlow: '内发光',
  bevel: '斜面和浮雕',
  bevelEmboss: '斜面和浮雕',
  solidFill: '颜色叠加',
  satin: '光泽',
  chromeFX: '光泽',
  stroke: '描边',
  frameFX: '描边',
  gradientOverlay: '渐变叠加',
  gradientFill: '渐变叠加',
  patternOverlay: '图案叠加',
  patternFill: '图案叠加'
};
const labels = {
  opacity: '不透明度',
  color: '颜色',
  blendMode: '混合模式',
  mode: '混合模式',
  size: '大小',
  blur: '大小',
  angle: '角度',
  distance: '距离',
  spread: '扩展',
  noise: '杂色',
  choke: '阻塞',
  position: '位置',
  depth: '深度',
  gradient: '渐变',
  contour: '等高线',
  useGlobalLight: '使用全局光',
  localLightingAngle: '光照角度',
  scale: '缩放'
};
const units = {
  pixelsUnit: ' px',
  percentUnit: '%',
  angleUnit: '°',
  Pixels: ' px',
  Percent: '%',
  Angle: '°'
};
function valueText(value, measure) {
  if (typeof value === 'boolean') return value ? '开' : '关';
  if (typeof value !== 'object' || value === null) return String(value ?? '');
  if ('_enum' in value) return String(value._value);
  if ('_unit' in value || 'units' in value) {
    const unit = value._unit ?? value.units;
    const number = value._value ?? value.value;
    if (units[unit] === ' px' && Number.isFinite(number)) return measure.length(number);
    return `${number}${units[unit] ?? ' ' + unit}`;
  }
  const rgb = [value.r ?? value.red, value.g ?? value.green ?? value.grain, value.b ?? value.blue];
  if (rgb.every(Number.isFinite))
    return '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  return null;
}
function parameters(value, measure) {
  const list = el('dl', null, 'effect-parameters');
  for (const [key, field] of Object.entries(value)) {
    if (['_obj', 'enabled', 'present', 'showInDialog'].includes(key)) continue;
    const text = valueText(field, measure);
    const cell = el('dd', text);
    if (text === null) {
      const group = el('details');
      group.append(el('summary', '查看参数'));
      group.ontoggle = () => {
        if (group.open && group.childElementCount === 1) group.append(parameters(field, measure));
      };
      cell.append(group);
    }
    list.append(el('dt', labels[key] || key), cell);
  }
  return list;
}
export function effectPanel(layer, measure) {
  const active = [],
    inactive = [];
  const data = layer.styleDetails || {};
  for (const [key, values] of Object.entries(data)) {
    if (['scale', 'disabled', '_obj'].includes(key)) continue;
    for (const value of [].concat(values)) {
      if (!value || typeof value !== 'object') continue;
      const name = names[key.replace(/Multi$/, '')] || key;
      (data.disabled || value.enabled === false ? inactive : active).push({ name, value });
    }
  }
  if (!active.length && !inactive.length && layer.effects) {
    for (const key of layer.effects.split('、')) active.push({ name: names[key] || key });
  }
  if (!active.length && !inactive.length) return null;
  const box = el('section', null, 'effect-panel');
  const heading = el('header');
  heading.append(el('h4', '图层效果'), el('small', `启用 ${active.length} 项`));
  box.append(heading);
  function effectRow({ name, value }) {
    if (!value) return el('span', name, 'effect-name');
    const row = el('details', null, 'effect-entry');
    row.append(el('summary', name));
    row.ontoggle = () => {
      if (row.open && row.childElementCount === 1) row.append(parameters(value, measure));
    };
    return row;
  }
  for (const item of active) box.append(effectRow(item));
  if (inactive.length) {
    const more = el('details', null, 'inactive-effects');
    more.append(el('summary', `已停用 · ${inactive.length} 项`));
    for (const item of inactive) more.append(effectRow(item));
    box.append(more);
  }
  return box;
}
