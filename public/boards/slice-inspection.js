import { apiUrl, el, image, link } from '../shared/ui.js';
import { canDownloadSlices } from '../shared/delivery-slices.js';
import { standaloneImage, assetUrl } from '../assets/asset-info.js';
import { centerGuides } from '../assets/slice-editor.js';
import { boardPacks } from '../releases/packs.js';
import { layerInspector } from './layer-inspector.js';

export function paintPartialBoard(row, boardSlices, previews, position) {
  boardSlices.sort((a, b) => (a.stackOrder ?? a.id) - (b.stackOrder ?? b.id));
  for (const slice of boardSlices) {
    if (slice.hidden) continue;
    const img = image(assetUrl(row.id, slice.id) + `?v=${slice.version}`, slice.name);
    position(img, slice);
    previews.prepend(img);
  }
}

export function sliceInspection({
  board,
  row,
  permissions,
  boardSlices,
  markedOnly,
  openSlice,
  overlay,
  previews,
  position,
  locate
}) {
  const slices = markedOnly ? boardSlices.filter((s) => s.marked === true) : boardSlices;
  const slicesByKey = new Map(slices.map((slice) => [slice.key, slice]));
  const boardLayers = (board.layers ?? []).filter((layer) => !layer.helper);
  const matched = new Set(boardLayers.map((layer) => layer.sliceKey ?? String(layer.layerId)));
  const raster = markedOnly ? undefined : standaloneImage(row);
  const layers = [
    ...(raster?.id === board.id ? [{ ...board, type: 'slice' }] : []),
    ...slices.filter((i) => !matched.has(i.key)).map((i) => ({ ...i, type: 'slice' })),
    ...boardLayers
  ];
  const sliceFor = (layer) =>
    layer.kind === 'board'
      ? raster
      : slicesByKey.get(
          layer.sliceKey ?? (layer.kind === 'slice' ? layer.key : String(layer.layerId))
        );
  const shown = new Map();
  const canIncludeHidden = !board.partial && permissions.includes('source');
  const unityUrl = apiUrl(`/releases/${row.id}/boards/${board.id}/unity.zip`);
  const unityExport = link('导出 Unity 布局', unityUrl, 'button unity-export');
  function updateUnityExport() {
    if (!canIncludeHidden) return;
    const ids = [...shown.keys()].map((index) => sliceFor(layers[index]).id);
    unityExport.href = ids.length ? `${unityUrl}?show=${ids.join(',')}` : unityUrl;
  }
  async function togglePreview(index) {
    if (shown.has(index)) {
      shown.get(index).remove();
      shown.delete(index);
      updateUnityExport();
      return false;
    }
    const slice = sliceFor(layers[index]);
    const img = image(assetUrl(row.id, slice.id) + `?v=${slice.version}`, slice.name);
    try {
      await img.decode();
    } catch {
      throw Error('切图预览加载失败，请重试。');
    }
    position(img, slice);
    img.style.zIndex = layers.length - index;
    previews.append(img);
    shown.set(index, img);
    updateUnityExport();
    return true;
  }
  const inspector = layerInspector(
    board,
    layers,
    (index) => {
      inspect(index);
      locate(sliceFor(layers[index]) || layers[index]);
    },
    openSlice,
    sliceFor,
    togglePreview,
    { markedOnly, canIncludeHidden }
  );
  const footer = el('div', null, 'inspector-footer');
  if (!board.partial && canDownloadSlices(permissions, row)) {
    boardPacks(footer, row, board, permissions);
    footer.append(unityExport);
  }
  footer.hidden = !footer.childElementCount;
  function inspect(index) {
    if (
      index !== undefined &&
      index === inspector.active &&
      overlay.querySelector('.selected-layer')
    )
      return inspector.reveal();
    overlay.replaceChildren();
    const l = layers[index];
    const slice = l && sliceFor(l);
    const bounds = slice || l;
    function draw(rect, center) {
      overlay.replaceChildren();
      const box = el('i', null, 'layer-box selected-layer');
      box.dataset.label = l.name || l.text;
      position(box, rect);
      overlay.append(box);
      centerGuides(overlay, board, rect, center);
    }
    if (bounds?.width > 0 && bounds.height > 0)
      draw(bounds, bounds.center ?? { x: bounds.width / 2, y: bounds.height / 2 });
    inspector.show(index, slice, draw);
  }
  function hit(p) {
    return layers
      .map((layer, i) => ({ layer, l: sliceFor(layer) || layer, i }))
      .filter(
        ({ layer, l, i }) =>
          (!layer.hidden || shown.has(inspector.previewOwner(i))) &&
          !layer.helper &&
          p.x >= l.x &&
          p.y >= l.y &&
          p.x < l.x + l.width &&
          p.y < l.y + l.height
      )
      .sort((a, b) => {
        if (shown.has(a.i) && shown.has(b.i)) return a.i - b.i;
        if (board.partial && !shown.has(a.i) && !shown.has(b.i)) return a.i - b.i;
        return (
          Number(shown.has(b.i)) - Number(shown.has(a.i)) ||
          a.l.width * a.l.height - b.l.width * b.l.height ||
          Number(a.layer.type === 'group') - Number(b.layer.type === 'group')
        );
      })[0]?.i;
  }
  return {
    panel: inspector.panel,
    footer,
    hit,
    inspect,
    restore() {
      inspect(inspector.active);
    },
    selectAsset(id) {
      const index = layers.findIndex((layer) => sliceFor(layer)?.id === id);
      if (index >= 0) inspect(index);
    }
  };
}
