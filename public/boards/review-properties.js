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
  panel.append(el('h3', '开发平台'), picker, caption, details);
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
    details.replaceChildren(
      el(
        'p',
        `${length(board.width)} × ${length(board.height)}　·　原图 ${board.width} × ${board.height} px`,
        'review-meta'
      )
    );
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
          const cell = el('dd', text);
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
        ['位置', `${length(item.x)}　${length(item.y)}`],
        ['大小', `${length(item.width)}　${length(item.height)}`],
        [
          '不透明度',
          Number.isFinite(item.opacity) ? `${Number((item.opacity * 100).toFixed(2))}%` : undefined
        ]
      ]);
      add('文本', [
        ['内容', item.text],
        ['字体', item.font],
        ['字号', item.fontSize ? length(item.fontSize) : undefined],
        [
          '对齐',
          { left: '左对齐', right: '右对齐', center: '居中', justifyAll: '两端对齐' }[
            item.alignment
          ] || item.alignment
        ],
        ['颜色', item.color],
        [
          '描边',
          item.strokeWidth ? `${length(item.strokeWidth)} ${item.strokeColor || ''}` : undefined
        ]
      ]);
      for (const style of item.textStyles || [])
        add('文字样式', [
          ['内容', item.text?.slice(style.from, style.to)],
          ['字体', style.font],
          ['字号', length(style.fontSize)],
          ['颜色', style.color],
          [
            '字间距',
            Number.isFinite(style.tracking)
              ? `${Number((style.tracking / 10).toFixed(2))}%`
              : undefined
          ],
          [
            '行高',
            style.autoLeading
              ? '自动'
              : Number.isFinite(style.leading)
                ? length(style.leading)
                : undefined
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

export function measureRegion(overlay, board, rect, length, position) {
  overlay.replaceChildren();
  if (!rect) return;
  const { x, y, width: w, height: h } = rect;
  const box = el('i', null, 'review-selection');
  position(box, rect);
  overlay.append(box);
  box.append(el('b', length(w), 'selection-width'), el('b', length(h), 'selection-height'));
  const cx = x + w / 2,
    cy = y + h / 2;
  for (const [gx, gy, gw, gh] of [
    [0, cy, x, 0],
    [x + w, cy, board.width - x - w, 0],
    [cx, 0, 0, y],
    [cx, y + h, 0, board.height - y - h]
  ]) {
    if (gw <= 0 && gh <= 0) continue;
    const guide = el('i', null, `review-guide ${gw ? 'horizontal' : 'vertical'}`);
    position(guide, { x: gx, y: gy, width: gw, height: gh });
    guide.append(el('b', length(gw || gh)));
    overlay.append(guide);
  }
}
