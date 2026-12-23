import { button, el } from '../shared/ui.js';
import { assetDownloadPath } from '../shared/delivery-slices.js';

import { paneDivider } from './pane-divider.js';
import { effectPanel } from './layer-effects.js';
import { layerIcon } from './layer-icons.js';
import { designMeasurements } from './design-measurements.js';

const types = {
  text: '文字',
  slice: '切图',
  group: '图层组',
  adjustment: '调整层',
  'smart-object': '智能对象',
  shape: '形状'
};

export function layerInspector(
  board,
  layers,
  selectLayer,
  openSlice,
  sliceFor,
  togglePreview,
  { markedOnly, canIncludeHidden } = {}
) {
  const measure = designMeasurements(board.designScale);
  const panel = el('section', null, 'layer-inspector');
  const list = el('div', null, 'layer-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', '选择图层');
  const details = el('section', null, 'layer-details');
  panel.append(
    el('h3', board.name),
    el('p', measure.boardSize(board.width, board.height), 'muted'),
    list,
    paneDivider(panel, 'height'),
    details
  );
  const buttons = layers.map((layer, index) => {
    const type = types[layer.type] || '图层';
    const slice = sliceFor(layer);
    const mode = slice?.marked && slice.mode;
    const label = layer.name || layer.text || '未命名';
    const item = button('', () => selectLayer(index), 'layer-row');
    item.title = `${mode === 'tight' ? '紧贴切图' : mode === 'frame' ? '框选切图' : type} · ${label}`;
    item.setAttribute('aria-label', item.title);
    item.setAttribute('aria-pressed', 'false');
    item.append(
      layerIcon(mode === 'tight' ? 'file' : mode === 'frame' ? 'group' : layer.type),
      el('span', label, 'layer-name')
    );
    if (layer.clipping) item.append(el('small', '剪贴', 'muted'));
    return item;
  });
  const children = new Map();
  const groupIds = new Set(layers.filter((l) => l.type === 'group').map((l) => l.layerId));
  layers.forEach((l, index) => {
    const parent = groupIds.has(l.parentId) ? l.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(index);
  });
  const rendered = new Set();
  const branches = new Map();
  const previewOwners = new Map();
  const inheritedLabels = new Map();
  function appendLayer(container, index, depth, inheritedOwner) {
    if (rendered.has(index)) return;
    rendered.add(index);
    const layer = layers[index];
    const hasPreview = layer.hidden && !!sliceFor(layer);
    const owner = hasPreview ? index : inheritedOwner;
    if (owner !== undefined) previewOwners.set(index, owner);
    const sub = layer.type === 'group' && children.get(layer.layerId);
    const row = el('div', null, 'tree-row');
    row.style.paddingInlineStart = `${Math.min(depth, 8) * 11}px`;
    container.append(row);
    if (sub?.length) {
      const nested = el('div', null, 'tree-children');
      const toggle = button('', () => expand(nested.hidden), 'tree-toggle');
      function expand(open) {
        nested.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.setAttribute('aria-label', `${open ? '折叠' : '展开'} ${layer.name}`);
      }
      expand(false);
      row.append(toggle);
      container.append(nested);
      branches.set(nested, expand);
      for (const child of sub) appendLayer(nested, child, depth + 1, owner);
    }
    row.append(buttons[index]);
    if (layer.hidden) {
      if (hasPreview) {
        const toggle = button(
          '',
          async () => {
            toggle.disabled = true;
            try {
              update(await togglePreview(index));
            } finally {
              toggle.disabled = false;
            }
          },
          'layer-preview-toggle'
        );
        function update(on) {
          for (const label of inheritedLabels.get(index) || [])
            label.textContent = on ? '随组显示' : '隐藏';
          toggle.replaceChildren(layerIcon(on ? 'eye' : 'eye-off'));
          toggle.setAttribute('aria-pressed', String(on));
          toggle.setAttribute('aria-label', `预览隐藏图层 ${layer.name}`);
          toggle.title = on ? '隐藏图层' : '显示图层';
          if (canIncludeHidden)
            toggle.title += on ? '，并从本次 Unity 导出中移除' : '，并加入本次 Unity 导出';
        }
        update(false);
        row.append(toggle);
      } else {
        const label = el('small', '隐藏', 'layer-hidden-label');
        if (owner !== undefined) {
          label.title = `随「${layers[owner].name}」的合成切图显示或隐藏`;
          if (!inheritedLabels.has(owner)) inheritedLabels.set(owner, []);
          inheritedLabels.get(owner).push(label);
        } else label.title = '此版本缺少该图层的独立切图';
        row.append(label);
      }
    }
  }
  for (const index of children.get(null) || []) appendLayer(list, index, 0);
  layers.forEach((_, index) => {
    if (!rendered.has(index)) appendLayer(list, index, 0);
  });
  if (!layers.length)
    list.append(
      el(
        'p',
        markedOnly ? '此画板没有标记切图，显示整张预览。' : '此画板暂无可检查的图层。',
        'muted'
      )
    );
  let active;
  function reveal() {
    if (!buttons[active]) return;
    for (
      let parent = buttons[active].parentElement;
      parent && parent !== list;
      parent = parent.parentElement
    )
      branches.get(parent)?.(true);
    const row = buttons[active].getBoundingClientRect();
    const area = list.getBoundingClientRect();
    if (row.top < area.top || row.bottom > area.bottom)
      list.scrollTop += row.top - area.top - (list.clientHeight - row.height) / 2;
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
      props.append(el('dt', key), el('dd', measure.length(value)));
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
    if (layer.hidden && !slice)
      details.append(
        el(
          'p',
          previewOwners.has(index)
            ? `此图层随「${layers[previewOwners.get(index)].name}」一起预览${canIncludeHidden ? '和导出' : ''}。`
            : markedOnly
              ? '此隐藏图层仅提供属性。'
              : '此版本缺少该图层的独立切图。',
          'muted'
        )
      );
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
      ['切图', layer.sliceWarning],
      ['文字', layer.text],
      ['字体', layer.font],
      ['字号', layer.fontSize && measure.font(layer.fontSize)],
      ['颜色', layer.color],
      ['路径', assetDownloadPath(layer)]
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
    const effects = effectPanel(layer, measure);
    if (effects) details.append(effects);
    details.scrollTop = 0;
    reveal();
  }
  return {
    panel,
    previewOwner: (index) => previewOwners.get(index),
    show,
    reveal,
    get active() {
      return active;
    }
  };
}
