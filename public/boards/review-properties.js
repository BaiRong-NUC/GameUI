import { button, el, input, select, notice } from '../shared/ui.js';
import { effectPanel } from './layer-effects.js';

const platforms = [
  ['ios', 'iOS · pt'],
  ['android', 'Android · dp'],
  ['web', 'Web · px'],
  ['mini', '微信小程序 · rpx'],
  ['pixel', '像素 · px'],
  ['ratio', '自定义倍率'],
  ['width', '指定宽度'],
  ['rem', 'CSS REM']
];
export function reviewProperties(board, changed) {
  const panel = el('section', null, 'review-properties');
  const picker = select(platforms, board.designScale?.platform || 'pixel');
  picker.setAttribute('aria-label', '选择开发平台');
  const custom = input('conversion', 'number');
  custom.min = '0.01';
  custom.step = 'any';
  const caption = el('label');
  caption.append(custom);
  const details = el('div');
  const platformBar = el('div', null, 'review-platform');
  const platformName = el('span'),
    dimensions = el('span');
  platformBar.append(el('i'), platformName, dimensions, picker);
  panel.append(platformBar, caption, details);
  let layer,
    codeOnly = false;
  const values = { ratio: 2, width: board.width, rem: 16 };
  function unit() {
    return { ios: 'pt', android: 'dp', mini: 'rpx', rem: 'rem' }[picker.value] || 'px';
  }
  function value(px) {
    const factor =
      {
        pixel: 1,
        mini: board.width / 750,
        ratio: values.ratio,
        width: board.width / values.width,
        rem: values.rem
      }[picker.value] ??
      (board.designScale?.factor || 1);
    return Number((px / factor).toFixed(3));
  }
  const length = (px) => `${value(px)}${unit()}`;
  function refresh() {
    details.replaceChildren();
    platformName.textContent = picker.selectedOptions[0].textContent.split(' · ')[0];
    dimensions.textContent = `${value(board.width)} × ${value(board.height)} ${unit()}`;
    platformBar.title = `原图 ${board.width} × ${board.height} px`;
    const item = layer || {
      name: board.name,
      x: 0,
      y: 0,
      width: board.width,
      height: board.height
    };
    const add = (name, fields) => {
      const list = el('dl', null, 'review-props');
      for (const [key, text] of fields)
        if (text !== undefined && text !== null && text !== '') {
          const cell = el('dd');
          if (Array.isArray(text)) {
            cell.className = 'review-pair';
            cell.append(...text.map((v) => el('span', v)));
          } else cell.textContent = text;
          if (key === '颜色' && /^#[0-9a-f]{6,8}$/i.test(text)) {
            const swatch = el('span', null, 'layer-color');
            swatch.style.backgroundColor = text;
            cell.prepend(swatch);
          }
          list.append(el('dt', key), cell);
        }
      if (list.children.length) details.append(el('h3', name), list);
    };
    if (!codeOnly) {
      add('样式信息', [
        [layer ? '图层' : '画板', item.name],
        ['位置', [length(item.x), length(item.y)]],
        ['大小', [length(item.width), length(item.height)]],
        [
          '不透明度',
          Number.isFinite(item.opacity) ? `${(item.opacity * 100).toFixed(2)}%` : undefined
        ]
      ]);
      const runs = item.textStyles?.length
        ? item.textStyles
        : typeof item.text === 'string'
          ? [item]
          : [];
      for (const run of runs)
        add('文本', [
          ['字体', run.font || item.font],
          [
            '对齐',
            { left: '左对齐', right: '右对齐', center: '居中', justifyAll: '两端对齐' }[
              item.alignment
            ] || item.alignment
          ],
          ['颜色', run.color || item.color],
          ['字号', run.fontSize ? length(run.fontSize) : undefined],
          [
            '字间距',
            Number.isFinite(run.tracking) ? `${Number((run.tracking / 10).toFixed(2))}%` : undefined
          ],
          [
            '行高',
            run.autoLeading
              ? 'normal'
              : Number.isFinite(run.leading)
                ? length(run.leading)
                : undefined
          ],
          ['内容', run !== item ? item.text?.slice(run.from, run.to) : item.text],
          [
            '描边',
            item.strokeWidth ? `${length(item.strokeWidth)} ${item.strokeColor || ''}` : undefined
          ]
        ]);
      const effects = effectPanel(item, { length });
      if (effects) details.append(effects);
    }
    const box = el('pre', snippet(item));
    const copy = button('复制代码', async () => {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(box.textContent);
      else {
        const range = document.createRange();
        range.selectNodeContents(box);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (!document.execCommand('copy')) throw Error('请选择代码后复制');
      }
      notice('代码已复制');
    });
    const bar = el('header');
    bar.append(el('h3', '代码'), copy);
    details.append(bar, box);
  }
  function snippet(i) {
    const [x, y, w, h] = [i.x, i.y, i.width, i.height].map(value);
    if (picker.value === 'ios')
      return (
        `let view = ${i.text ? 'UILabel' : 'UIView'}(frame: CGRect(x: ${x}, y: ${y}, width: ${w}, height: ${h}))` +
        (i.text ? `\nview.text = ${JSON.stringify(i.text)}` : '') +
        (i.font && i.fontSize
          ? `\nview.font = UIFont(name: ${JSON.stringify(i.font)}, size: ${value(i.fontSize)})`
          : '')
      );
    if (picker.value === 'android')
      return `Modifier.offset(x = ${x}.dp, y = ${y}.dp)\n    .size(width = ${w}.dp, height = ${h}.dp)`;
    const css = [
      ['position', 'absolute'],
      ['left', length(i.x)],
      ['top', length(i.y)],
      ['width', length(i.width)],
      ['height', length(i.height)]
    ];
    if (i.font) css.push(['font-family', JSON.stringify(i.font)]);
    if (i.fontSize) css.push(['font-size', length(i.fontSize)]);
    if (i.color) css.push(['color', i.color]);
    if (Number.isFinite(i.opacity)) css.push(['opacity', i.opacity]);
    return css.map(([name, val]) => `${name}: ${val};`).join('\n');
  }
  picker.onchange = () => {
    const key = picker.value;
    caption.hidden = !(key in values);
    if (!caption.hidden) {
      caption.replaceChildren(
        document.createTextNode(
          { ratio: '每单位像素数', width: '目标宽度（px）', rem: '根字号（px）' }[key]
        ),
        custom
      );
      custom.value = values[key];
    }
    refresh();
    changed();
  };
  custom.oninput = () => {
    if (custom.validity.valid && custom.valueAsNumber > 0) {
      values[picker.value] = custom.valueAsNumber;
      refresh();
      changed();
    }
  };
  caption.hidden = true;
  refresh();
  return {
    panel,
    length,
    show(item, code) {
      layer = item;
      codeOnly = code;
      refresh();
    }
  };
}

export function measureRegion(overlay, board, rect, hovered, layers, length, position) {
  overlay.replaceChildren();
  const frame = { x: 0, y: 0, width: board.width, height: board.height };
  function outline(region, cls) {
    const node = el('i', null, cls);
    position(node, region);
    overlay.append(node);
    return node;
  }
  if (hovered && hovered !== rect) {
    outline(hovered, 'review-hover');
    for (const x of [hovered.x, hovered.x + hovered.width])
      outline({ x, y: 0, width: 0, height: board.height }, 'review-hover-line vertical');
    for (const y of [hovered.y, hovered.y + hovered.height])
      outline({ x: 0, y, width: board.width, height: 0 }, 'review-hover-line horizontal');
  }
  if (!rect) return;
  const { x, y, width: w, height: h } = rect;
  const box = outline(rect, 'review-selection');
  if (rect === hovered) {
    box.append(el('b', length(w), 'selection-width'), el('b', length(h), 'selection-height'));
    return;
  }
  const contains = (outer, inner) =>
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height &&
    (outer.width > inner.width || outer.height > inner.height);
  const parent =
    rect.parentId != null &&
    layers.find((l) => String(l.layerId) === String(rect.parentId) && contains(l, rect));
  const container =
    (hovered && contains(hovered, rect) && hovered) ||
    parent ||
    layers.find((l) => l.type === 'group' && contains(l, rect)) ||
    frame;
  let outer = container,
    inner = rect;
  if (hovered && contains(rect, hovered)) {
    outer = rect;
    inner = hovered;
  }
  if (outer !== frame && outer !== rect && outer !== hovered) outline(outer, 'review-container');
  const cx = x + w / 2,
    cy = y + h / 2;
  const rx = inner.x,
    ry = inner.y,
    right = rx + inner.width,
    bottom = ry + inner.height;
  const mx = rx + inner.width / 2,
    my = ry + inner.height / 2;
  let segments = [
    [outer.x, my, rx - outer.x, 0],
    [right, my, outer.x + outer.width - right, 0],
    [mx, outer.y, 0, ry - outer.y],
    [mx, bottom, 0, outer.y + outer.height - bottom]
  ];
  if (hovered && !contains(rect, hovered) && !contains(hovered, rect)) {
    segments = [];
    const hr = hovered.x + hovered.width,
      hb = hovered.y + hovered.height;
    if (hr < x) segments.push([hr, cy, x - hr, 0]);
    if (x + w < hovered.x) segments.push([x + w, cy, hovered.x - x - w, 0]);
    if (hb < y) segments.push([cx, hb, 0, y - hb]);
    if (y + h < hovered.y) segments.push([cx, y + h, 0, hovered.y - y - h]);
  }
  for (const [gx, gy, gw, gh] of segments) {
    if (gw <= 0 && gh <= 0) continue;
    const guide = el('i', null, `review-guide ${gw ? 'horizontal' : 'vertical'}`);
    position(guide, { x: gx, y: gy, width: gw, height: gh });
    guide.append(el('b', length(gw || gh)));
    overlay.append(guide);
  }
}
