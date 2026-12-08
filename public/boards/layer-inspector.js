import { button, el } from '../shared/ui.js';

const types = {
  text: '文字',
  slice: '切图',
  group: '图层组',
  adjustment: '调整层',
  'smart-object': '智能对象',
  shape: '形状'
};

const effectNames = {
  dropShadow: '投影',
  innerShadow: '内阴影',
  outerGlow: '外发光',
  innerGlow: '内发光',
  bevel: '斜面和浮雕',
  solidFill: '颜色叠加',
  satin: '光泽',
  stroke: '描边',
  gradientOverlay: '渐变叠加',
  patternOverlay: '图案叠加'
};

export function layerInspector(board, layers, selectLayer, openSlice) {
  const panel = el('section', null, 'layer-inspector');
  const list = el('div', null, 'layer-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', '选择图层');
  const details = el('section', null, 'layer-details');
  panel.append(
    el('h3', board.name),
    el('p', `${board.width} × ${board.height} px`, 'muted'),
    list,
    details
  );
  const buttons = layers.map((layer, index) => {
    const type = types[layer.type] || '图层';
    const label = layer.name || layer.text || '未命名';
    const item = button('', () => selectLayer(index), 'layer-row');
    item.title = `${type} · ${label}`;
    item.setAttribute('aria-label', item.title);
    item.setAttribute('aria-pressed', 'false');
    const icon = el(
      'span',
      { text: 'T', slice: '✂', group: '▸', adjustment: '◐' }[layer.type] || '▱',
      'layer-icon'
    );
    icon.setAttribute('aria-hidden', 'true');
    item.append(icon, el('span', label, 'layer-name'));
    if (layer.depth) item.style.paddingInlineStart = `${9 + Math.min(6, layer.depth) * 10}px`;
    if (layer.hidden || layer.clipping)
      item.append(
        el(
          'small',
          [layer.hidden && '隐藏', layer.clipping && '剪贴'].filter(Boolean).join(' · '),
          'muted'
        )
      );
    list.append(item);
    return item;
  });
  if (!layers.length) list.append(el('p', '此画板暂无可检查的图层。', 'muted'));
  let active;
  function reveal() {
    // Scroll the two inspector panes without moving the document or stealing focus.
    for (const scroller of [list, panel.closest('.inspector-scroll')]) {
      const row = buttons[active].getBoundingClientRect();
      const area = scroller.getBoundingClientRect();
      if (row.top < area.top || row.bottom > area.bottom)
        scroller.scrollTop += row.top - area.top - (scroller.clientHeight - row.height) / 2;
    }
  }
  function show(index, slice, draw) {
    buttons[active]?.setAttribute('aria-pressed', 'false');
    active = index;
    const layer = layers[index];
    details.replaceChildren();
    if (!layer) return;
    buttons[index].setAttribute('aria-pressed', 'true');
    const props = el('dl', null, 'props');
    for (const [key, value] of Object.entries({
      X: layer.x,
      Y: layer.y,
      W: layer.width,
      H: layer.height
    })) {
      props.append(el('dt', key), el('dd', `${value} px`));
    }
    if (slice && openSlice) details.append(openSlice(slice, draw));
    else if (slice) {
      const center = slice.center ?? { x: slice.width / 2, y: slice.height / 2 };
      details.append(
        el('h4', '切图画布'),
        el('p', `${slice.width} × ${slice.height} px · 中心点 (${center.x}, ${center.y})`)
      );
    }
    details.append(el('h4', '所选图层属性'), props);
    const extra = el('dl', null, 'layer-extra');
    const base =
      layer.clipping &&
      layers.find((l) => l.layerId === layer.clipBaseId && layer.clipBaseId !== undefined);
    for (const [key, value] of [
      ['图层类型', types[layer.type]],
      ['调整', layer.adjustment],
      ['剪贴基底', base?.name],
      ['像素蒙版', layer.pixelMask],
      ['矢量蒙版', layer.vectorMask],
      ['混合模式', layer.blendMode],
      [
        '图层效果',
        layer.effects
          ?.split('、')
          .map((name) => effectNames[name] || name)
          .join('、')
      ],
      ['切图', layer.sliceWarning],
      ['文字', layer.text],
      ['字体', layer.font],
      ['字号', layer.fontSize && `${layer.fontSize} px`],
      ['颜色', layer.color],
      ['路径', layer.path]
    ]) {
      if (!value) continue;
      const cell = el('dd', value);
      if (key === '颜色' && CSS.supports('color', value)) {
        const swatch = el('span', null, 'layer-color');
        swatch.style.backgroundColor = value;
        swatch.setAttribute('role', 'img');
        swatch.setAttribute('aria-label', `颜色 ${value}`);
        swatch.title = value;
        cell.prepend(swatch);
      }
      extra.append(el('dt', key), cell);
    }
    if (extra.childElementCount) details.append(extra);
    for (const [key, values] of Object.entries(layer.styleDetails ?? {})) {
      if (key === 'scale' || key === 'disabled') continue;
      for (const value of [].concat(values)) {
        const effect = el('details');
        const disabled = layer.styleDetails.disabled || value.enabled === false;
        const params = el('pre', JSON.stringify(value, null, 2));
        effect.append(
          el('summary', (effectNames[key] || key) + (disabled ? '（已停用）' : '')),
          params
        );
        details.append(effect);
      }
    }
    reveal();
  }
  return {
    panel,
    show,
    reveal,
    get active() {
      return active;
    }
  };
}
