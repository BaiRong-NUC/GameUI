import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const module = { exports: {} };
runInNewContext(
  await readFile(new URL('../photoshop-panel/slice-marks.js', import.meta.url), 'utf8'),
  {
    module,
    setTimeout,
    clearTimeout
  }
);
const { bindSliceMarks, changeMarks, selection } = module.exports;
const kinds = {
  GROUP: 'group',
  SOLIDFILL: 'solidFill',
  GRADIENTFILL: 'gradientFill',
  PATTERNFILL: 'patternFill'
};
const bounds = { left: -17, top: 23, right: 43, bottom: 47 };

function photoshop() {
  let id = 100;
  const layers = new Map();
  const history = [],
    commands = [];
  const doc = { id: 1, layers: [], activeLayers: [], artboards: [] };
  function siblings(layer) {
    return layer.parent?.layers ?? doc.layers;
  }
  function remove(layer) {
    const list = siblings(layer);
    const index = list.indexOf(layer);
    assert.notEqual(index, -1);
    list.splice(index, 1);
    return index;
  }
  function add(name, kind = 'pixel', parent = null) {
    const layer = {
      id: id++,
      name,
      kind,
      parent,
      bounds,
      boundsNoEffects: bounds,
      visible: true,
      ...(kind === kinds.GROUP && { layers: [] }),
      move(relative, placement) {
        assert.equal(placement, 'after');
        remove(this);
        const list = siblings(relative);
        list.splice(list.indexOf(relative) + 1, 0, this);
        this.parent = relative.parent;
      },
      async delete() {
        assert.equal(this.kind, kinds.SOLIDFILL, 'only the guide may be deleted');
        remove(this);
        layers.delete(this.id);
      }
    };
    siblings(layer).push(layer);
    layers.set(layer.id, layer);
    return layer;
  }
  doc.groupLayers = async ([layer]) => {
    const parent = layer.parent,
      list = siblings(layer),
      index = remove(layer);
    const wrapper = add('组', kinds.GROUP, parent);
    remove(wrapper);
    list.splice(index, 0, wrapper);
    layer.parent = wrapper;
    wrapper.layers.push(layer);
    doc.activeLayers = [wrapper];
    return wrapper;
  };
  const ps = {
    app: { documents: [doc], activeDocument: doc },
    constants: { LayerKind: kinds, ElementPlacement: { PLACEAFTER: 'after' } },
    core: {
      executeAsModal: (fn) =>
        fn({
          hostControl: {
            async suspendHistory({ documentID, name }) {
              assert.equal(documentID, doc.id);
              return name;
            },
            async resumeHistory(name, commit) {
              history.push({ name, commit });
            }
          }
        })
    },
    action: {
      addNotificationListener(events, cb) {
        this.notify = cb;
      },
      async batchPlay(batch) {
        return batch.map((command) => {
          commands.push(command);
          const layer = layers.get(command._target.at(-1)._id);
          switch (command._obj) {
            case 'get':
              return { generatorSettings: layer.settings, hasVectorMask: !!layer.hasVectorMask };
            case 'select':
              if (!command.selectionModifier) doc.activeLayers = [];
              assert.ok(layer);
              doc.activeLayers.push(layer);
              return {};
            case 'set':
              layer.settings = { [command.property]: { json: command.to.json } };
              return {};
            case 'make': {
              if (ps.failMake) return { _obj: 'error', message: 'shape failed' };
              const guide = add('矩形', kinds.SOLIDFILL, doc.activeLayers[0].parent);
              guide.hasVectorMask = true;
              const shape = command.using.shape;
              guide.bounds = guide.boundsNoEffects = Object.fromEntries(
                Object.keys(bounds).map((k) => [k, shape[k]._value])
              );
              doc.activeLayers = [guide];
              return { layerID: guide.id };
            }
            case 'ungroupLayersEvent': {
              const list = siblings(layer),
                index = remove(layer);
              list.splice(index, 0, ...layer.layers);
              for (const child of layer.layers) child.parent = layer.parent;
              layers.delete(layer.id);
              return {};
            }
            default:
              throw Error('unexpected ' + command._obj);
          }
        });
      }
    }
  };
  const expected = () => ({ documentId: doc.id, key: selection(doc, kinds).key });
  const apply = (operation, options = {}) =>
    changeMarks(ps, expected(), operation, { visible: true, ...options });
  return { ps, doc, add, apply, expected, commands, history };
}

test('紧贴标记和取消保留图层 ID、原名、可见性、组内层序，父子多选只处理父级', async () => {
  const { doc, add, apply } = photoshop();
  const group = add('按钮', kinds.GROUP),
    caption = add('字', 'text', group),
    icon = add('Icon -h- 2');
  icon.visible = false;
  doc.activeLayers = [caption, group, icon];
  await apply('tight');
  assert.deepEqual(
    doc.layers.map((l) => l.name),
    ['-h-按钮', '-h-Icon -h- 2']
  );
  assert.equal(caption.name, '字');
  await apply('cancel');
  assert.deepEqual(doc.layers, [group, icon]);
  assert.deepEqual([group.name, icon.name, icon.visible], ['按钮', 'Icon -h- 2', false]);
});

test('逐项框选使用固定或原始边界，取消时还原已有组和图层', async () => {
  const { doc, add, apply, commands } = photoshop();
  const board = add('画板', kinds.GROUP);
  doc.artboards.push(board);
  const top = add('前', 'pixel', board),
    group = add('按钮', kinds.GROUP, board),
    text = add('字', 'text', group);
  const icon = add('-h-图标', 'pixel', board),
    bottom = add('后', 'pixel', board);
  doc.activeLayers = [group, icon];
  await apply('frame', { width: 90, visible: false });
  const [first, second] = doc.activeLayers;
  assert.deepEqual(board.layers, [top, first, second, bottom]);
  for (const [wrapper, original] of [
    [first, group],
    [second, icon]
  ]) {
    const [content, guide] = wrapper.layers;
    assert.equal(content, original);
    assert.equal(wrapper.name, '-s-' + original.name);
    assert.deepEqual(guide.bounds, { left: -17, top: 23, right: 73, bottom: 47 });
    assert.deepEqual(
      [guide.name, guide.kind, guide.fillOpacity, guide.visible],
      ['-slice-', kinds.SOLIDFILL, 15, false]
    );
  }
  const shape = commands.find((c) => c._obj === 'make').using;
  assert.equal(shape.shape._obj, 'rectangle');
  assert.equal(shape.strokeStyle.strokeStyleLineDashSet.length, 2);
  doc.activeLayers = [text, first.layers[1], second];
  await apply('cancel');
  assert.deepEqual(board.layers, [top, group, icon, bottom]);
  assert.deepEqual(group.layers, [text]);
  assert.deepEqual(doc.activeLayers, [group, icon]);
  assert.equal(icon.name, '图标');
});

test('显示切图区域只影响标记组内的矢量辅助层', async () => {
  const { doc, add, apply } = photoshop();
  const group = add('设计', kinds.GROUP),
    source = add('图形', 'pixel', group);
  const other = add('-slice-', kinds.SOLIDFILL);
  other.hasVectorMask = true;
  doc.activeLayers = [source];
  await apply('frame');
  const wrapper = doc.activeLayers[0],
    guide = wrapper.layers[1];
  const raster = add('-slice-', 'pixel', wrapper),
    fill = add('-slice-', kinds.SOLIDFILL, wrapper);
  const lookalikes = ['-slice-副本', '-SLICE-', ' -slice-'].map((name) =>
    add(name, kinds.SOLIDFILL, wrapper)
  );
  for (const layer of lookalikes) layer.hasVectorMask = true;
  guide.kind = kinds.GRADIENTFILL;
  doc.activeLayers = [];
  await apply('areas', { visible: false });
  assert.deepEqual(
    [guide.visible, other.visible, raster.visible, fill.visible],
    [false, true, true, true]
  );
  assert.ok(lookalikes.every((layer) => layer.visible));
  await apply('areas');
  assert.equal(guide.visible, true);
  assert.deepEqual(doc.activeLayers, []);
});

test('取消蓝湖包装保留原组，手工标记的多层组保留内容和组 ID', async () => {
  const { doc, add, apply } = photoshop();
  const wrapper = add('-s-卡片', kinds.GROUP),
    card = add('卡片', kinds.GROUP, wrapper);
  add('-slice-', kinds.SOLIDFILL, wrapper).hasVectorMask = true;
  const manual = add('-s-手工', kinds.GROUP),
    a = add('甲', 'pixel', manual),
    b = add('乙', 'pixel', manual);
  add('-slice-', kinds.SOLIDFILL, manual).hasVectorMask = true;
  doc.activeLayers = [wrapper, manual];
  await apply('cancel');
  assert.deepEqual(doc.layers, [card, manual]);
  assert.deepEqual(manual.layers, [a, b]);
  assert.equal(manual.name, '手工');
});

test('用户改名或替换辅助层后，取消自建框保留新图层', async () => {
  const { doc, add, apply } = photoshop();
  const source = add('初稿');
  doc.activeLayers = [source];
  await apply('frame');
  const wrapper = doc.activeLayers[0];
  await wrapper.layers[1].delete();
  source.name = '改稿';
  const replacement = add('-slice-', kinds.SOLIDFILL, wrapper);
  replacement.hasVectorMask = true;
  await apply('cancel');
  assert.deepEqual(doc.layers, [source, replacement]);
  assert.equal(source.name, '改稿');
});

test('选择已切换则不写，剪贴堆栈、锁定层、空边界和宿主中途报错请求回滚', async () => {
  const { doc, ps, add, apply, expected, history } = photoshop();
  const overlay = add('纹理'),
    base = add('底');
  overlay.isClippingMask = true;
  doc.activeLayers = [overlay];
  const stale = expected();
  doc.activeLayers = [base];
  await assert.rejects(changeMarks(ps, stale, 'tight'), /选择已变化/);
  await assert.rejects(changeMarks(ps, { documentId: 300 }, 'tight'), /文档已切换/);
  assert.equal(history.length, 0);
  await assert.rejects(apply('frame'), /剪贴组/);
  overlay.isClippingMask = false;
  base.allLocked = true;
  await assert.rejects(apply('tight'), /可编辑/);
  base.allLocked = false;
  base.bounds = { ...bounds, right: bounds.left };
  await assert.rejects(apply('frame'), /宽高/);
  base.bounds = bounds;
  ps.failMake = true;
  await assert.rejects(apply('frame'), /shape failed/);
  assert.deepEqual(
    history.map((h) => h.commit),
    [false, false, false, false]
  );
});

test('PSB 组的 bounds 为整幅文档时，面板占位与框选都使用实际内容边界', async () => {
  const { ps, doc, add } = photoshop();
  const nodes = new Map();
  const ui = {
    addEventListener() {},
    getElementById(id) {
      if (!nodes.has(id))
        nodes.set(id, {
          value: '',
          style: {},
          classList: { toggle() {} },
          setAttribute() {},
          addEventListener() {}
        });
      return nodes.get(id);
    }
  };
  const el = (name) => ui.getElementById('slice-' + name);
  const layer = add('按钮', kinds.GROUP);
  add('按钮内容', 'pixel', layer);
  layer.bounds = { left: 0, top: 0, right: 12000, bottom: 20000 };
  bindSliceMarks((fn) => fn(), ps, ui);
  assert.equal(el('tight').disabled, true);
  doc.activeLayers = [layer];
  ps.action.notify('select');
  await new Promise((resolve) => setTimeout(resolve, 125));
  assert.equal(el('width').placeholder, '60');
  assert.equal(el('height').placeholder, '24');
  await el('frame').onclick();
  assert.deepEqual(doc.activeLayers[0].layers[1].bounds, bounds);
  await el('tight').onclick();
  await el('tight').onclick();
  assert.equal(el('tight').textContent, '取消当前标记');
  el('width').value = '12.3';
  await el('frame').onclick();
  assert.match(el('feedback').textContent, /正整数/);
  assert.equal(layer.name, '-h-按钮');
  el('width').value = '80';
  await el('frame').onclick();
  assert.equal(el('frame').disabled, true);
  assert.equal(el('width').placeholder, '80');
  assert.deepEqual(doc.activeLayers[0].layers[1].bounds, { ...bounds, right: bounds.left + 80 });
  await el('tight').onclick();
  assert.equal(el('tight').textContent, '紧贴元素切图');
  assert.deepEqual(doc.activeLayers, [layer]);
});
