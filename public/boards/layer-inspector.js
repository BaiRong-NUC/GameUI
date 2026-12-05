import { button, el } from '../shared/ui.js';

export function layerInspector(board, layers, selectLayer) {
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
    const type = { text: '文字', slice: '切图' }[layer.type] || '图层';
    const label = layer.name || layer.text || '未命名';
    const item = button('', () => selectLayer(index), 'layer-row');
    item.title = `${type} · ${label}`;
    item.setAttribute('aria-label', item.title);
    item.setAttribute('aria-pressed', 'false');
    const icon = el('span', { text: 'T', slice: '✂' }[layer.type] || '▱', 'layer-icon');
    icon.setAttribute('aria-hidden', 'true');
    item.append(icon, el('span', label, 'layer-name'));
    list.append(item);
    return item;
  });
  if (!layers.length) list.append(el('p', '此画板暂无可检查的图层。', 'muted'));
  let active;
  function show(index) {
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
    details.append(el('h4', '所选图层属性'), props);
    const extra = el('dl', null, 'layer-extra');
    for (const [key, value] of [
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
        cell.replaceChildren(swatch);
      }
      extra.append(el('dt', key), cell);
    }
    if (extra.childElementCount) details.append(extra);
  }
  return { panel, show };
}
