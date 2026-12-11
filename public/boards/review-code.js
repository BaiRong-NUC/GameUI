import { actionMenu } from '../shared/action-menu.js';
import { el } from '../shared/ui.js';
import { reviewColor, reviewEffects } from './review-effects.js';
import { reviewTextRuns } from './review-text.js';

const finite = Number.isFinite;
const round = (n) => Number(n.toFixed(4));
let menuId = 0;

function alignment(item) {
  const a = item.alignment?.toLowerCase();
  if (a?.includes('justif')) return 'justified';
  return ['center', 'left', 'right'].includes(a) ? a : undefined;
}

function iosCode(item, platform, swift) {
  const { opacity, radii, fills, shadows, strokes } = reviewEffects(item);
  const textColor = (run) => reviewColor(run.color, item.fillOpacity ?? 1);
  const isText = item.type === 'text' || typeof item.text === 'string';
  const name = isText ? 'label' : 'view';
  const type = isText ? 'UILabel' : 'UIView';
  const outerShadows = shadows.filter((s) => !s.inset && s.color);
  const textShadow = isText && outerShadows.length === 1 ? outerShadows[0] : null;
  const number = (px) => platform.value(px);
  const [x, y, w, h] = [item.x, item.y, item.width, item.height].map((v) => number(v ?? 0));
  const lines = [];
  function line(code) {
    lines.push(code + (swift ? '' : ';'));
  }
  function declare(type, name, expression) {
    line(`${swift ? 'let ' : type + ' *'}${name} = ${expression}`);
  }
  function boundsPath(view, insetPx = 0, roundCorners = true) {
    const inset = number(insetPx);
    let bounds = `${view}.bounds`;
    if (inset)
      bounds = swift
        ? `${bounds}.insetBy(dx: ${inset}, dy: ${inset})`
        : `CGRectInset(${bounds}, ${inset}, ${inset})`;
    const radius =
      roundCorners && radii?.[0] && radii.every((r) => r === radii[0])
        ? number(Math.max(0, radii[0] - insetPx))
        : 0;
    if (radius)
      return swift
        ? `UIBezierPath(roundedRect: ${bounds}, cornerRadius: ${radius})`
        : `[UIBezierPath bezierPathWithRoundedRect:${bounds} cornerRadius:${radius}]`;
    return swift ? `UIBezierPath(rect: ${bounds})` : `[UIBezierPath bezierPathWithRect:${bounds}]`;
  }
  function string(s) {
    const escaped = s.replace(/["\\\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (c) => {
      const simple = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
      if (simple[c]) return simple[c];
      const n = c.charCodeAt(0);
      if (swift) return `\\u{${n.toString(16)}}`;
      if (n < 128) return '\\' + n.toString(8).padStart(3, '0');
      return n < 160 ? `\\xc2\\${n.toString(8)}` : `\\u${n.toString(16)}`;
    });
    return `${swift ? '' : '@'}"${escaped}"`;
  }
  function uiColor({ r, g, b, a }) {
    const [red, green, blue] = [r, g, b].map((v) => `${v}/255.0`);
    return swift
      ? `UIColor(red: ${red}, green: ${green}, blue: ${blue}, alpha: ${round(a)})`
      : `[UIColor colorWithRed:${red} green:${green} blue:${blue} alpha:${round(a)}]`;
  }
  function applyShadow(layer, shadow) {
    line(
      `${layer}.shadowColor = ${uiColor({ ...shadow.color, a: 1 })}.${swift ? 'cgColor' : 'CGColor'}`
    );
    line(`${layer}.shadowOpacity = ${round(shadow.color.a)}`);
    const dx = number(shadow.x),
      dy = number(shadow.y);
    line(
      `${layer}.shadowOffset = ${swift ? `CGSize(width: ${dx}, height: ${dy})` : `CGSizeMake(${dx}, ${dy})`}`
    );
    line(`${layer}.shadowRadius = ${number(Math.max(0, shadow.blur - shadow.spread) / 2)}`);
  }
  function font(run) {
    const size = run.fontSize > 0 ? number(run.fontSize) : 'UIFont.systemFontSize';
    const system = swift
      ? `UIFont.systemFont(ofSize: ${size})`
      : `[UIFont systemFontOfSize:${size}]`;
    if (!run.font) return system;
    return swift
      ? `UIFont(name: ${string(run.font)}, size: ${size}) ?? ${system}`
      : `[UIFont fontWithName:${string(run.font)} size:${size}] ?: ${system}`;
  }
  const rect = swift
    ? `CGRect(x: ${x}, y: ${y}, width: ${w}, height: ${h})`
    : `CGRectMake(${x}, ${y}, ${w}, ${h})`;
  declare(type, name, swift ? `${type}()` : `[[${type} alloc] init]`);
  line(`${name}.frame = ${rect}`);
  if (isText) {
    const runs = reviewTextRuns(item);
    const base = runs[0],
      align = alignment(item);
    const text = string(item.text ?? '');
    line(`label.numberOfLines = 0`);
    if (base.font || base.fontSize > 0) line(`label.font = ${font(base)}`);
    const baseColor = textColor(base);
    if (baseColor) line(`label.textColor = ${uiColor(baseColor)}`);
    const nsAlign =
      align && (swift ? `.${align}` : `NSTextAlignment${align[0].toUpperCase()}${align.slice(1)}`);
    if (align) line(`label.textAlignment = ${nsAlign}`);
    const stroke = strokes[0];
    const outside = stroke?.position === 'outside';
    if (textShadow) {
      declare('NSShadow', 'shadow', swift ? 'NSShadow()' : '[[NSShadow alloc] init]');
      line(`shadow.shadowBlurRadius = ${number(textShadow.blur)}`);
      line(`shadow.shadowColor = ${uiColor(textShadow.color)}`);
      const dx = number(textShadow.x),
        dy = number(textShadow.y);
      line(
        `shadow.shadowOffset = ${swift ? `CGSize(width: ${dx}, height: ${dy})` : `CGSizeMake(${dx}, ${dy})`}`
      );
    }
    const rich =
      !!stroke ||
      !!textShadow ||
      runs.length > 1 ||
      runs.some((r) => r.tracking || (!r.autoLeading && r.leading > 0));
    if (!rich) line(`label.text = ${text}`);
    else {
      declare(
        'NSMutableAttributedString',
        'text',
        swift
          ? `NSMutableAttributedString(string: ${text})`
          : `[[NSMutableAttributedString alloc] initWithString:${text}]`
      );
      for (const [i, run] of runs.entries()) {
        if (!run.to) continue;
        const attrs = [];
        function attr(key, value, numeric = false) {
          const nsKey = 'NS' + key[0].toUpperCase() + key.slice(1) + 'AttributeName';
          attrs.push(
            `    ${swift ? '.' + key : nsKey}: ${numeric && !swift ? `@(${value})` : value}`
          );
        }
        attr(
          'font',
          run.font || run.fontSize > 0 ? font(run) : swift ? 'label.font!' : 'label.font'
        );
        const color = textColor(run);
        if (color) attr('foregroundColor', uiColor(color));
        if (textShadow) attr('shadow', 'shadow');
        if (run.tracking && run.fontSize > 0)
          attr('kern', number((run.tracking * run.fontSize) / 1000), true);
        if (align || (!run.autoLeading && run.leading > 0)) {
          const p = `paragraph${i + 1}`;
          declare(
            'NSMutableParagraphStyle',
            p,
            swift ? 'NSMutableParagraphStyle()' : '[[NSMutableParagraphStyle alloc] init]'
          );
          if (align) line(`${p}.alignment = ${nsAlign}`);
          if (!run.autoLeading && run.leading > 0) {
            line(`${p}.minimumLineHeight = ${number(run.leading)}`);
            line(`${p}.maximumLineHeight = ${number(run.leading)}`);
          }
          attr('paragraphStyle', p);
        }
        if (stroke) {
          // NSStrokeWidth is a percentage of the font size and straddles the glyph edge.
          const width = (outside ? -200 : -100) * stroke.width;
          const percent =
            run.fontSize > 0
              ? round(width / run.fontSize)
              : `${number(width)} / label.font.pointSize`;
          attr('strokeWidth', percent, true);
          if (stroke.color) attr('strokeColor', uiColor(stroke.color));
        }
        const range = `${run.from}, ${run.to - run.from}`;
        line(
          swift
            ? `text.addAttributes([\n${attrs.join(',\n')}\n], range: NSRange(location: ${run.from}, length: ${run.to - run.from}))`
            : `[text addAttributes:@{\n${attrs.join(',\n')}\n} range:NSMakeRange(${range})]`
        );
      }
      line('label.attributedText = text');
      if (outside) {
        // Repaint the original glyph fill over the inner half of the wider stroke.
        declare(
          'NSMutableAttributedString',
          'fillText',
          swift ? 'NSMutableAttributedString(attributedString: text)' : '[text mutableCopy]'
        );
        line(
          swift
            ? 'fillText.removeAttribute(.strokeWidth, range: NSRange(location: 0, length: text.length))'
            : '[fillText removeAttribute:NSStrokeWidthAttributeName range:NSMakeRange(0, text.length)]'
        );
        declare(
          'UILabel',
          'fillLabel',
          swift ? 'UILabel(frame: label.bounds)' : '[[UILabel alloc] initWithFrame:label.bounds]'
        );
        line('fillLabel.numberOfLines = label.numberOfLines');
        line('fillLabel.textAlignment = label.textAlignment');
        line('fillLabel.attributedText = fillText');
        line(`fillLabel.isAccessibilityElement = ${swift ? 'false' : 'NO'}`);
        line(swift ? 'label.addSubview(fillLabel)' : '[label addSubview:fillLabel]');
      }
    }
  } else {
    const fill =
      fills.findLast((f) => f.kind === 'color' && f.source !== 'stroke')?.color ??
      reviewColor(item.color);
    if (radii?.every((r) => r === radii[0])) line(`view.layer.cornerRadius = ${number(radii[0])}`);
    if (fill) line(`view.backgroundColor = ${uiColor(fill)}`);
    for (const [i, shadow] of shadows.filter((s) => s.inset && s.color).entries()) {
      const clip = `shadowClip${i + 1}`,
        inner = `innerShadow${i + 1}`,
        path = `shadowPath${i + 1}`;
      const margin =
        Math.max(Math.abs(shadow.x), Math.abs(shadow.y)) +
        shadow.blur * 2 +
        Math.abs(shadow.spread) +
        1;
      declare('CALayer', clip, swift ? 'CALayer()' : '[CALayer layer]');
      line(`${clip}.frame = view.bounds`);
      line(`${clip}.cornerRadius = view.layer.cornerRadius`);
      line(`${clip}.masksToBounds = ${swift ? 'true' : 'YES'}`);
      declare('CALayer', inner, swift ? 'CALayer()' : '[CALayer layer]');
      line(`${inner}.frame = ${clip}.bounds`);
      declare('UIBezierPath', path, boundsPath('view', -margin, false));
      const hole = boundsPath('view', shadow.spread);
      line(
        swift
          ? `${path}.append(${hole}.reversing())`
          : `[${path} appendPath:[${hole} bezierPathByReversingPath]]`
      );
      line(`${inner}.shadowPath = ${path}.${swift ? 'cgPath' : 'CGPath'}`);
      applyShadow(inner, shadow);
      line(swift ? `${clip}.addSublayer(${inner})` : `[${clip} addSublayer:${inner}]`);
      line(swift ? `view.layer.addSublayer(${clip})` : `[view.layer addSublayer:${clip}]`);
    }
    for (const [i, stroke] of strokes.filter((s) => s.color).entries()) {
      const width = number(stroke.width);
      if (strokes.length === 1 && stroke.position === 'inside') {
        line(`view.layer.borderWidth = ${width}`);
        line(`view.layer.borderColor = ${uiColor(stroke.color)}.${swift ? 'cgColor' : 'CGColor'}`);
      } else {
        const border = `stroke${i + 1}`;
        const inset = stroke.width * ({ inside: 0.5, outside: -0.5 }[stroke.position] ?? 0);
        declare('CAShapeLayer', border, swift ? 'CAShapeLayer()' : '[CAShapeLayer layer]');
        line(`${border}.path = ${boundsPath('view', inset)}.${swift ? 'cgPath' : 'CGPath'}`);
        line(`${border}.fillColor = ${swift ? 'nil' : 'NULL'}`);
        line(`${border}.strokeColor = ${uiColor(stroke.color)}.${swift ? 'cgColor' : 'CGColor'}`);
        line(`${border}.lineWidth = ${width}`);
        line(swift ? `view.layer.addSublayer(${border})` : `[view.layer addSublayer:${border}]`);
      }
    }
  }
  let outer = name;
  for (const [i, shadow] of (textShadow ? [] : outerShadows).entries()) {
    // Each CALayer has one shadow. Preserve the preceding layer when stacking effects.
    if (i) {
      const wrapper = `shadowView${i + 1}`;
      declare(
        'UIView',
        wrapper,
        swift ? `UIView(frame: ${outer}.frame)` : `[[UIView alloc] initWithFrame:${outer}.frame]`
      );
      line(`${outer}.frame = ${wrapper}.bounds`);
      line(swift ? `${wrapper}.addSubview(${outer})` : `[${wrapper} addSubview:${outer}]`);
      outer = wrapper;
    }
    const layer = `${outer}.layer`;
    line(`${outer}.clipsToBounds = ${swift ? 'false' : 'NO'}`);
    applyShadow(layer, shadow);
    if (!isText && (shadow.spread || (!fills.length && !item.color))) {
      line(
        `${layer}.shadowPath = ${boundsPath(outer, -shadow.spread)}.${swift ? 'cgPath' : 'CGPath'}`
      );
    }
  }
  line(`${outer}.alpha = ${round(opacity)}`);
  line(swift ? `self.view.addSubview(${outer})` : `[self.view addSubview:${outer}]`);
  return lines.join('\n');
}

function cssColor({ r, g, b, a }) {
  if (a < 1) return `rgba(${r}, ${g}, ${b}, ${round(a)})`;
  return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
}

function platformCode(item, platform) {
  const { key, length, value } = platform;
  const { opacity, radii, fills, shadows, strokes } = reviewEffects(item);
  const dims = [item.x, item.y, item.width, item.height].map((n) => n ?? 0);
  if (key === 'android') {
    const [x, y, w, h] = dims.map((n) => `${value(n)}.dp`);
    const code = [`Modifier.offset(x = ${x}, y = ${y})`, `    .size(width = ${w}, height = ${h})`];
    if (finite(item.opacity)) code.push(`    .alpha(${round(item.opacity)}f)`);
    return code.join('\n');
  }
  const [x, y, w, h] = dims.map((n) => length(n));
  const lines = [
    `position: absolute;`,
    `left: ${x};`,
    `top: ${y};`,
    `width: ${w};`,
    `height: ${h};`
  ];
  const prop = (key, val) => lines.push(`${key}: ${val};`);
  const text = item.type === 'text' || typeof item.text === 'string';
  const run = item.textStyles?.[0] ?? item;
  const font = run.font || item.font,
    size = run.fontSize ?? item.fontSize;
  if (font)
    prop(
      'font-family',
      '"' + font.replace(/["\\\x00-\x1f]/g, (c) => '\\' + c.charCodeAt(0).toString(16) + ' ') + '"'
    );
  if (size > 0) prop('font-size', length(size));
  const fill = text
    ? reviewColor(run.color ?? item.color, item.fillOpacity ?? 1)
    : (fills.findLast((f) => f.kind === 'color' && f.source !== 'stroke')?.color ??
      reviewColor(item.color));
  if (radii) prop('border-radius', radii.map((r) => length(r)).join(' '));
  if (fill) prop(text ? 'color' : 'background-color', cssColor(fill));
  if (alignment(item)) prop('text-align', alignment(item).replace('justified', 'justify'));
  if (run.tracking) prop('letter-spacing', `${round(run.tracking / 1000)}em`);
  if (!run.autoLeading && run.leading > 0) prop('line-height', length(run.leading));
  const shadowValues = shadows
    .filter((s) => s.color && !(s.inset && text))
    .map((s) => {
      const sizes = [s.x, s.y, Math.max(0, s.blur - (text ? 0 : s.spread))];
      if (!text && s.spread) sizes.push(s.spread);
      return `${s.inset ? 'inset ' : ''}${sizes.map((n) => length(n)).join(' ')} ${cssColor(s.color)}`;
    });
  const stroke = strokes[0];
  if (text && stroke) {
    const outside = stroke.position === 'outside';
    prop(
      '-webkit-text-stroke',
      [length(outside ? 2 * stroke.width : stroke.width), stroke.color && cssColor(stroke.color)]
        .filter(Boolean)
        .join(' ')
    );
    if (outside) prop('paint-order', 'stroke fill');
  }
  if (!text) {
    for (const s of strokes.filter((s) => s.color)) {
      const size = length(s.position === 'center' ? s.width / 2 : s.width);
      const paint = `0 0 0 ${size} ${cssColor(s.color)}`;
      if (s.position !== 'outside') shadowValues.unshift(`inset ${paint}`);
      if (s.position !== 'inside') shadowValues.unshift(paint);
    }
  }
  if (shadowValues.length) prop(text ? 'text-shadow' : 'box-shadow', shadowValues.join(',\n  '));
  prop('opacity', round(opacity));
  return lines.join('\n');
}

function highlight(code, source) {
  const tokens =
    /(@?"(?:\\.|[^"\\])*")|(#[\da-f]{6,8}\b|-?\b\d+(?:\.\d+)?(?:\.dp|rpx|rem|px|em|f)?\b)|(\b(?:let|false|true|nil|NULL|NO|YES)\b)|(\b[A-Z]\w*\b)|([-\w]+(?=:))|([=*])/g;
  const fragment = document.createDocumentFragment();
  let end = 0;
  for (const m of source.matchAll(tokens)) {
    const kind = m[1]
      ? 'string'
      : m[2]
        ? 'number'
        : m[3]
          ? 'keyword'
          : m[4]
            ? 'type'
            : m[5]
              ? 'property'
              : 'operator';
    fragment.append(source.slice(end, m.index), el('span', m[0], `review-code-${kind}`));
    end = m.index + m[0].length;
  }
  fragment.append(source.slice(end));
  code.replaceChildren(fragment);
}

async function copyCode(code) {
  const text = code.textContent;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // LAN HTTP and denied clipboard permissions can still support copying a user selection.
    if (!code.isConnected || code.textContent !== text) return false;
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(code);
    selection.removeAllRanges();
    selection.addRange(range);
    const plainText = (event) => {
      if (event.clipboardData) {
        event.clipboardData.setData('text/plain', text);
        event.preventDefault();
      }
    };
    document.addEventListener('copy', plainText);
    try {
      if (!document.execCommand('copy')) return false;
      selection.removeAllRanges();
      return true;
    } catch {
      return false;
    } finally {
      document.removeEventListener('copy', plainText);
    }
  }
}

export function createReviewCode() {
  let iosLanguage = 'Objective-C';
  function render(item, platform) {
    const section = el('section', null, 'review-code');
    const toolbar = el('div', null, 'review-code-toolbar');
    const ios = platform.key === 'ios';
    let language = ios ? iosLanguage : { android: 'Kotlin', mini: 'WXSS' }[platform.key] || 'CSS';
    toolbar.append(el('h3', '代码', 'review-code-title'));
    if (ios) {
      const picker = el('button', language, 'review-code-language');
      picker.type = 'button';
      picker.setAttribute('aria-label', `代码语言，${language}`);
      const menu = actionMenu(picker, `review-code-language-${++menuId}`, 'center');
      menu.classList.add('review-code-menu');
      picker.setAttribute('aria-expanded', 'false');
      menu.ontoggle = () =>
        picker.setAttribute('aria-expanded', String(menu.matches(':popover-open')));
      toolbar.onkeydown = (e) => {
        if (e.key === 'Escape' && menu.matches(':popover-open')) {
          e.stopPropagation();
          menu.hidePopover();
          picker.focus({ preventScroll: true });
        }
      };
      for (const lang of ['Objective-C', 'Swift']) {
        const option = el('button', lang);
        option.type = 'button';
        option.setAttribute('aria-pressed', String(lang === language));
        option.onclick = () => {
          language = iosLanguage = lang;
          picker.textContent = lang;
          picker.setAttribute('aria-label', `代码语言，${lang}`);
          for (const button of menu.children)
            button.setAttribute('aria-pressed', String(button === option));
          menu.hidePopover();
          picker.focus({ preventScroll: true });
          refresh();
        };
        menu.append(option);
      }
      toolbar.append(picker, menu);
    } else toolbar.append(el('span', language, 'review-code-language'));
    const copy = el('button', '复制代码', 'review-code-copy');
    copy.type = 'button';
    const status = el('div', null, 'review-code-status');
    status.setAttribute('role', 'status');
    const pre = el('pre', null, 'review-code-pre'),
      code = el('code');
    let revision = 0,
      feedbackTimer;
    copy.onclick = async () => {
      const current = revision;
      const copied = await copyCode(code);
      if (current !== revision) return;
      status.textContent = copied ? '代码已复制' : '代码已选中，请手动复制';
      clearTimeout(feedbackTimer);
      feedbackTimer = setTimeout(() => (status.textContent = ''), 3000);
    };
    toolbar.append(copy);
    pre.append(code);
    section.append(toolbar, status, pre);
    function refresh() {
      revision++;
      clearTimeout(feedbackTimer);
      status.textContent = '';
      highlight(
        code,
        ios ? iosCode(item, platform, language === 'Swift') : platformCode(item, platform)
      );
    }
    refresh();
    return section;
  }
  return { render };
}
