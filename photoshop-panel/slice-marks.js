const guideName = '-slice-';
const settingsKey = 'gameuiSliceMark';
const titles = {
  tight: '紧贴元素切图',
  frame: '框选切图',
  cancel: '取消当前标记',
  areas: '显示切图区域'
};

function isFrame(layer, kinds) {
  return layer.kind === kinds.GROUP && /^-s-/i.test(layer.name);
}

function guideCandidate(layer, kinds) {
  return (
    layer.name === guideName &&
    [kinds.SOLIDFILL, kinds.GRADIENTFILL, kinds.PATTERNFILL].includes(layer.kind)
  );
}

function selection(doc, kinds) {
  const selected = Array.from(doc?.activeLayers || []);
  const owners = new Map();
  for (const layer of selected) {
    let owner = layer;
    for (let p = layer; p && p.typename !== 'Document'; p = p.parent) {
      if (isFrame(p, kinds)) {
        owner = p;
        break;
      }
    }
    owners.set(owner.id, owner);
  }
  const layers = Array.from(owners.values()).filter((layer) => {
    for (let p = layer.parent; p && p.typename !== 'Document'; p = p.parent) {
      if (owners.has(p.id)) return false;
    }
    return true;
  });
  const modes = layers.map((layer) =>
    isFrame(layer, kinds) ? 'frame' : /^-h-/i.test(layer.name) ? 'tight' : 'plain'
  );
  return {
    layers,
    modes,
    // Check the actual selection again inside executeAsModal, including after a document switch.
    key: JSON.stringify([doc?.id, selected.map((l) => l.id), layers.map((l) => [l.id, l.name])])
  };
}

function artworkBounds(layer, kinds) {
  // Photoshop can report the entire PSB canvas as a group's bounds, even for a small group.
  const bounds =
    layer.kind === kinds.GROUP || guideCandidate(layer, kinds)
      ? layer.boundsNoEffects
      : layer.bounds;
  if (!bounds) return null;
  const px = (v) => Number(v?._value ?? v);
  return {
    left: px(bounds.left),
    top: px(bounds.top),
    right: px(bounds.right),
    bottom: px(bounds.bottom)
  };
}

function frameBounds(layer, kinds, size) {
  const bounds = artworkBounds(layer, kinds);
  if (!bounds) throw Error(`无法读取「${layer.name}」的内容边界。`);
  const { left, top } = bounds;
  const right = size.width == null ? bounds.right : left + size.width;
  const bottom = size.height == null ? bounds.bottom : top + size.height;
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top)
    throw Error('切图宽高必须大于零，请检查图层边界或固定尺寸。');
  return { left, top, right, bottom };
}

function makeGuide(bounds) {
  const pixels = (_value) => ({ _unit: 'pixelsUnit', _value });
  const color = (red, green, blue) => ({
    _obj: 'solidColorLayer',
    color: { _obj: 'RGBColor', red, grain: green, blue }
  });
  return {
    _obj: 'make',
    _target: [{ _ref: 'contentLayer' }],
    using: {
      _obj: 'contentLayer',
      type: color(22, 208, 255),
      shape: {
        _obj: 'rectangle',
        unitValueQuadVersion: 1,
        left: pixels(bounds.left),
        top: pixels(bounds.top),
        right: pixels(bounds.right),
        bottom: pixels(bounds.bottom),
        topLeft: pixels(0),
        topRight: pixels(0),
        bottomLeft: pixels(0),
        bottomRight: pixels(0)
      },
      strokeStyle: {
        _obj: 'strokeStyle',
        strokeStyleVersion: 2,
        fillEnabled: true,
        strokeEnabled: true,
        strokeStyleLineWidth: pixels(1),
        strokeStyleContent: color(54, 153, 255),
        strokeStyleLineDashSet: [4, 2].map((_value) => ({ _unit: 'noneUnit', _value })),
        strokeStyleLineAlignment: {
          _enum: 'strokeStyleLineAlignment',
          _value: 'strokeStyleAlignInside'
        }
      }
    }
  };
}

const layerRef = (id) => ({ _ref: 'layer', _id: id });

async function play(action, commands) {
  const results = await action.batchPlay(commands, {});
  const error = results.find((r) => r._obj === 'error');
  if (error) throw Error(error.message || 'Photoshop 未完成图层操作。');
  return results;
}

async function select(action, layers) {
  if (!layers.length) return;
  await play(
    action,
    layers.map((layer, i) => ({
      _obj: 'select',
      _target: [layerRef(layer.id)],
      makeVisible: false,
      ...(i && { selectionModifier: { _enum: 'selectionModifierType', _value: 'addToSelection' } })
    }))
  );
}

function guideCandidates(doc, kinds) {
  const guides = [];
  function visit(layers, framed) {
    for (const layer of layers) {
      if (framed && guideCandidate(layer, kinds)) guides.push(layer);
      if (layer.kind === kinds.GROUP) visit(layer.layers, isFrame(layer, kinds));
    }
  }
  visit(doc.layers, false);
  return guides;
}

async function vectorGuides(action, candidates) {
  if (!candidates.length) return [];
  const props = await play(
    action,
    candidates.map((l) => ({
      _obj: 'get',
      _target: [{ _property: 'hasVectorMask' }, layerRef(l.id)]
    }))
  );
  return candidates.filter((_, i) => props[i].hasVectorMask === true);
}

async function wrapLayer(ps, doc, layer, options) {
  const siblings = Array.from(layer.parent?.layers || doc.layers);
  const index = siblings.findIndex((sibling) => sibling.id === layer.id);
  if (index < 0 || layer.isClippingMask || siblings[index - 1]?.isClippingMask)
    throw Error(`「${layer.name}」属于剪贴组，请选择包含完整剪贴组的图层组。`);
  const bounds = frameBounds(layer, ps.constants.LayerKind, options);
  const name = layer.name.replace(/^-h-/i, '');
  await select(ps.action, [layer]);
  if (name !== layer.name) layer.name = name;
  const wrapper = await doc.groupLayers([layer]);
  if (layer.parent?.id !== wrapper.id) throw Error('未能将选中图层移入切图组。');
  wrapper.name = '-s-' + name;
  await select(ps.action, [layer]);
  const [created] = await play(ps.action, [makeGuide(bounds)]);
  const guide = doc.activeLayers[0];
  if (
    guide?.kind !== ps.constants.LayerKind.SOLIDFILL ||
    guide.id === layer.id ||
    (typeof created.layerID === 'number' && guide.id !== created.layerID)
  )
    throw Error('Photoshop 未创建矩形切图区域。');
  guide.name = guideName;
  guide.fillOpacity = 15;
  await guide.move(layer, ps.constants.ElementPlacement.PLACEAFTER);
  if (guide.parent?.id !== wrapper.id) throw Error('切图区域未放入目标组。');
  guide.visible = options.visible;
  // Save ownership in the new wrapper's PSD metadata. The original layer stays intact.
  await play(ps.action, [
    {
      _obj: 'set',
      _target: [{ _property: 'generatorSettings' }, layerRef(wrapper.id)],
      property: settingsKey,
      to: { _obj: 'null', json: JSON.stringify({ guide: guide.id, source: layer.id }) }
    }
  ]);
  return wrapper;
}

async function cancelFrame(ps, wrapper) {
  const children = Array.from(wrapper.layers);
  const [descriptor] = await play(ps.action, [{ _obj: 'get', _target: [layerRef(wrapper.id)] }]);
  const json = descriptor.generatorSettings?.[settingsKey]?.json;
  const owner = json ? JSON.parse(json) : null;
  const guides = await vectorGuides(
    ps.action,
    children.filter((l) => guideCandidate(l, ps.constants.LayerKind))
  );
  const registered = guides.find((l) => l.id === owner?.guide);
  if (guides.length > 1 && !registered)
    throw Error(`「${wrapper.name}」内有多个切图区域，请先确认辅助层。`);
  const knownWrapper = children.some((l) => l.id === owner?.source);
  const guide = knownWrapper ? registered : guides[0];
  const content = children.filter((l) => l.id !== guide?.id);
  const name = wrapper.name.slice(3);
  // Lanhu also wraps a single source (including a group), with its original name untouched.
  const unwrap =
    content.length && (knownWrapper || (guide && content.length === 1 && content[0].name === name));
  if (guide) await guide.delete();
  if (!unwrap) {
    wrapper.name = name;
    return [wrapper];
  }
  await select(ps.action, [wrapper]);
  await play(ps.action, [{ _obj: 'ungroupLayersEvent', _target: [layerRef(wrapper.id)] }]);
  return content;
}

async function changeMarks(ps, expected, operation, options = {}) {
  await ps.core.executeAsModal(
    async (context) => {
      const doc = ps.app.documents.length && ps.app.activeDocument;
      if (!doc || doc.id !== expected.documentId) throw Error('文档已切换，请重新选择。');
      const kinds = ps.constants.LayerKind;
      const current = selection(doc, kinds);
      if (operation !== 'areas' && (!current.layers.length || current.key !== expected.key))
        throw Error('图层选择已变化，请重新操作。');
      const suspension = await context.hostControl.suspendHistory({
        documentID: doc.id,
        name: titles[operation]
      });
      let commit = false;
      try {
        if (operation === 'areas') {
          const guides = await vectorGuides(ps.action, guideCandidates(doc, kinds));
          for (const guide of guides) {
            if (guide.visible !== options.visible) guide.visible = options.visible;
          }
        } else {
          const boards = new Set(Array.from(doc.artboards, (b) => b.id));
          const result = [];
          for (const [index, layer] of current.layers.entries()) {
            const mode = current.modes[index];
            if ((operation === 'cancel' && mode === 'plain') || operation === mode) {
              result.push(layer);
              continue;
            }
            if (
              boards.has(layer.id) ||
              layer.isBackgroundLayer ||
              layer.allLocked ||
              layer.name === guideName
            )
              throw Error(`请选择可编辑的普通图层或组：「${layer.name}」。`);
            if (operation === 'cancel' && mode === 'frame')
              result.push(...(await cancelFrame(ps, layer)));
            else if (operation === 'frame') result.push(await wrapLayer(ps, doc, layer, options));
            else if (operation === 'cancel' || (operation === 'tight' && mode === 'plain')) {
              layer.name = operation === 'tight' ? '-h-' + layer.name : layer.name.slice(3);
              result.push(layer);
            } else throw Error('请先取消现有标记。');
          }
          await select(ps.action, result);
        }
        if (context.isCancelled) throw Error('切图操作已取消。');
        commit = true;
      } finally {
        await context.hostControl.resumeHistory(suspension, commit);
      }
    },
    { commandName: titles[operation] }
  );
}

function bindSliceMarks(run, ps = require('photoshop'), ui = document) {
  const el = (name) => ui.getElementById('slice-' + name);
  const panel = el('marks');
  if (!panel) return;
  const tight = el('tight'),
    frame = el('frame'),
    areas = el('areas');
  const width = el('width'),
    height = el('height'),
    feedback = el('feedback');
  const kinds = ps.constants.LayerKind;
  let state,
    documentId,
    busy = false,
    showNew = true,
    timer,
    dirtyAreas = true,
    areaRead = 0,
    errorForSelection;

  function disable(control, value) {
    control.disabled = value;
    control.setAttribute('aria-disabled', String(value));
  }
  async function updateAreas(doc) {
    const version = ++areaRead;
    const guides = doc ? await vectorGuides(ps.action, guideCandidates(doc, kinds)) : [];
    if (version !== areaRead || busy || doc?.id !== documentId) return;
    const visible = guides.filter((g) => g.visible).length;
    areas.indeterminate = visible > 0 && visible < guides.length;
    if (guides.length) showNew = visible === guides.length;
    areas.checked = showNew;
    areas.setAttribute('aria-checked', areas.indeterminate ? 'mixed' : String(showNew));
  }
  async function refresh() {
    if (busy || panel.style?.display === 'none') return;
    const doc = ps.app.documents.length ? ps.app.activeDocument : null;
    const current = selection(doc, kinds);
    const { layers, modes } = current;
    if (state?.key !== current.key) {
      width.value = height.value = '';
      errorForSelection = null;
    }
    if (doc?.id !== documentId) dirtyAreas = true;
    documentId = doc?.id;
    state = current;
    const marked = modes.filter((m) => m !== 'plain').length;
    const cancel = marked > 0;
    const boards = new Set(Array.from(doc?.artboards || [], (b) => b.id));
    const protectedLayer = layers.some(
      (l) => l.allLocked || l.isBackgroundLayer || boards.has(l.id) || l.name === guideName
    );
    const disabled = !layers.length || protectedLayer;
    tight.textContent = cancel ? titles.cancel : titles.tight;
    tight.classList.toggle('cancel-mark', cancel);
    disable(tight, disabled);
    disable(frame, disabled || modes.every((m) => m === 'frame'));
    width.disabled = height.disabled = frame.disabled;
    disable(areas, !doc);
    let bounds;
    if (layers.length === 1) {
      const guide =
        modes[0] === 'frame' && Array.from(layers[0].layers).find((l) => guideCandidate(l, kinds));
      bounds = artworkBounds(guide || layers[0], kinds);
    }
    width.placeholder = bounds ? String(bounds.right - bounds.left) : '宽';
    height.placeholder = bounds ? String(bounds.bottom - bounds.top) : '高';
    if (errorForSelection) feedback.textContent = errorForSelection;
    else if (!doc) feedback.textContent = '请先打开 Photoshop 文档。';
    else if (!layers.length) feedback.textContent = '在图层列表里选择层或组';
    else if (protectedLayer) feedback.textContent = '请选择可编辑的普通图层或组。';
    else feedback.textContent = '在图层列表里选择层或组';
    feedback.title = layers.map((layer) => layer.name).join('、');
    el('note').style.display = cancel ? 'block' : 'none';
    if (dirtyAreas) {
      dirtyAreas = false;
      try {
        await updateAreas(doc);
      } catch {
        // A document can close or enter another modal operation while reading guide properties.
        dirtyAreas = true;
      }
    }
  }

  function schedule(event) {
    if (event !== 'select') dirtyAreas = true;
    clearTimeout(timer);
    timer = setTimeout(refresh, 100);
  }
  async function apply(operation) {
    if (busy || !state) return;
    const expected = { documentId, key: state.key };
    const visible = operation === 'areas' ? !!areas.checked : showNew;
    areaRead++;
    errorForSelection = null;
    try {
      await run(async () => {
        const dimension = (input) => {
          const value = input.value.trim();
          if (!value) return undefined;
          if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
            throw Error('固定尺寸请输入正整数像素，或留空使用图层尺寸。');
          return Number(value);
        };
        busy = true;
        for (const control of [tight, frame, areas]) disable(control, true);
        try {
          const options =
            operation === 'frame'
              ? { width: dimension(width), height: dimension(height), visible }
              : { visible };
          await changeMarks(ps, expected, operation, options);
          if (operation === 'areas') showNew = visible;
        } catch (error) {
          errorForSelection = error.message;
        } finally {
          busy = false;
        }
      });
    } finally {
      dirtyAreas = true;
      await refresh();
    }
  }
  tight.onclick = () =>
    !tight.disabled && apply(state.modes.some((m) => m !== 'plain') ? 'cancel' : 'tight');
  frame.onclick = () => !frame.disabled && apply('frame');
  areas.onclick = () => {
    if (areas.disabled || busy) return;
    areas.checked = areas.indeterminate || !areas.checked;
    return apply('areas');
  };
  const events = [
    'select',
    'open',
    'close',
    'make',
    'delete',
    'set',
    'show',
    'hide',
    'move',
    'duplicate',
    'transform',
    'historyStateChanged'
  ];
  ps.action.addNotificationListener(events, schedule);
  ui.addEventListener('visibilitychange', schedule);
  refresh();
  return refresh;
}

module.exports = { bindSliceMarks, changeMarks, selection };
