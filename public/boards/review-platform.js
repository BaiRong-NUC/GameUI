const platforms = {
  ios: ['iOS', 'pt'],
  android: ['Android', 'dp'],
  web: ['Web', 'px'],
  mini: ['微信小程序', 'rpx'],
  pixel: ['像素', 'px']
};
let nextId = 0;

export function createReviewPlatform(board, changed, { photoshop, preference } = {}) {
  const sourceKey = Object.hasOwn(platforms, board.designScale?.platform)
    ? board.designScale.platform
    : 'pixel';
  const sourceFactor = board.designScale?.factor || 1;
  const saved = preference && localStorage.getItem(preference);
  const initial =
    photoshop && (!board.designScale || (sourceKey === 'web' && sourceFactor === 1))
      ? 'ios'
      : sourceKey;
  let applied = {
    key: Object.hasOwn(platforms, saved) ? saved : initial,
    ratio: 2,
    width: board.width,
    widthUnit: 'px',
    rem: 12
  };
  const element = document.createElement('div');
  element.className = 'review-platform-picker';
  const id = `review-platform-settings-${++nextId}`;
  // Only static control definitions are interpolated. Board data is assigned below.
  const rows = Object.entries(platforms)
    .map(
      ([key, [name, unit]]) => `<label class="rp-platform">
        <input type="radio" name="mode" value="${key}"><span>${name}</span><span>${unit}</span>
      </label>`
    )
    .join('');
  element.innerHTML = `
    <button type="button" class="rp-toggle" aria-label="选择开发平台" aria-expanded="false" aria-controls="${id}">
      <span class="rp-device" aria-hidden="true"></span><span class="rp-name"></span><span class="rp-size"></span>
    </button>
    <form id="${id}" class="rp-settings" aria-label="开发平台设置" hidden novalidate>
      <div class="rp-platforms">${rows}</div>
      <div class="rp-custom">
        <p>自定义</p>
        <div class="rp-row">
          <label><input type="radio" name="mode" value="ratio">像素 x</label>
          <input name="ratio" type="number" step="any" min="0" aria-label="像素倍率">
        </div>
        <div class="rp-row">
          <label><input type="radio" name="mode" value="width">指定宽度</label>
          <input name="width" type="number" step="any" min="0" aria-label="目标宽度">
          <select name="widthUnit" aria-label="指定宽度单位"><option>px</option><option>pt</option><option>dp</option><option>rpx</option></select>
        </div>
        <div class="rp-row">
          <label><input type="radio" name="mode" value="rem">CSS REM</label>
          <input name="rem" type="number" step="any" min="0" aria-label="REM 根字号">
          <span class="rp-suffix">px</span>
        </div>
        <button type="submit" class="rp-apply">确定</button>
      </div>
      <details class="rp-help"><summary>帮助 <span aria-hidden="true">?</span></summary>
        <p>像素倍率表示每个标注单位对应的原图像素数。指定宽度按比例换算整张画板。CSS REM 按填写的根字号换算。</p>
      </details>
      <div class="rp-source"><span class="rp-original"></span><span class="rp-density"></span></div>
    </form>`;

  const toggle = element.querySelector('.rp-toggle');
  const name = element.querySelector('.rp-name');
  const size = element.querySelector('.rp-size');
  const form = element.querySelector('form');
  const fields = form.elements;
  const apply = form.querySelector('.rp-apply');
  const help = form.querySelector('details');
  const original = element.querySelector('.rp-original');
  original.textContent = `${board.width}px × ${board.height}px`;
  if (board.designScale) original.classList.add('rp-photoshop');
  element.querySelector('.rp-density').textContent = `${platforms[sourceKey][0]} @${sourceFactor}x`;
  element.querySelector('.rp-source').title = '原图尺寸与设计倍率';

  function factor(settings) {
    switch (settings.key) {
      case 'pixel':
        return 1;
      case 'mini':
        return board.width / 750;
      case 'ratio':
        return settings.ratio;
      case 'width':
        return board.width / settings.width;
      case 'rem':
        return settings.rem;
      default:
        return sourceFactor;
    }
  }
  function unit() {
    if (applied.key === 'width') return applied.widthUnit;
    if (applied.key === 'rem') return 'rem';
    return platforms[applied.key]?.[1] || 'px';
  }
  const value = (px) => Number((px / factor(applied)).toFixed(3));
  const length = (px) => `${Number(value(px).toFixed(unit() === 'rem' ? 3 : 2))}${unit()}`;

  function selection() {
    const key = fields.mode.value;
    const next = { ...applied, key };
    if (!Object.hasOwn(platforms, key)) {
      next[key] = fields[key].valueAsNumber;
      if (!(next[key] > 0) || !Number.isFinite(next[key])) return null;
      if (key === 'width') next.widthUnit = fields.widthUnit.value;
    }
    return next;
  }
  function updateApply() {
    const next = selection();
    apply.disabled = !next || Object.keys(next).every((key) => next[key] === applied[key]);
  }
  function renderToggle(open) {
    element.classList.toggle('is-open', open);
    form.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    const customName = { ratio: `像素 x ${applied.ratio}`, width: '指定宽度', rem: 'CSS REM' };
    name.textContent = open
      ? '选择开发平台'
      : platforms[applied.key]?.[0] || customName[applied.key];
    size.textContent = `${value(board.width)} × ${value(board.height)} ${unit()}`;
    toggle.title = open ? '收起开发平台设置' : `${name.textContent} · ${size.textContent}`;
    toggle.setAttribute('aria-description', toggle.title);
  }
  function outside(event) {
    if (!element.contains(event.target)) close();
  }
  function escape(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
    toggle.focus();
  }
  function close() {
    if (form.hidden) return;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('focusin', outside, true);
    document.removeEventListener('keydown', escape);
    renderToggle(false);
  }
  toggle.onclick = () => {
    if (!form.hidden) return close();
    fields.mode.value = applied.key;
    for (const key of ['ratio', 'width', 'widthUnit', 'rem']) fields[key].value = applied[key];
    help.open = false;
    updateApply();
    renderToggle(true);
    element.closest('.review-side')?.scrollTo(0, 0);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', escape);
  };
  function edit(event) {
    const control = event.target;
    if (control.matches('input[type=number], select')) {
      fields.mode.value = control.name === 'widthUnit' ? 'width' : control.name;
    }
    updateApply();
  }
  form.oninput = form.onchange = edit;
  form.onsubmit = (event) => {
    event.preventDefault();
    updateApply();
    if (apply.disabled) return;
    applied = selection();
    if (preference && Object.hasOwn(platforms, applied.key))
      localStorage.setItem(preference, applied.key);
    close();
    toggle.focus();
    changed?.();
  };
  renderToggle(false);
  return {
    element,
    length,
    value,
    get key() {
      return applied.key;
    },
    close
  };
}
