#target photoshop
/* GameUI Hub local exporter. Does not save or alter the source document. */
(function () {
  var config = $.global.GAMEUI_EXPORT_CONFIG || null;
  if (!app.documents.length) {
    alert('请先打开包含画板的 PSD / PSB。');
    return;
  }
  var source = app.activeDocument,
    originalLayer = sourceActiveLayer(),
    originalSelection = selectedLayerIds(),
    selectedOnly = config ? config.selectedOnly === true : true;
  function sourceActiveLayer() {
    return app.activeDocument.activeLayer;
  }
  function selectedLayerIds() {
    var ids = [],
      ref = new ActionReference(),
      desc,
      list,
      i;
    try {
      ref.putProperty(stringIDToTypeID('property'), stringIDToTypeID('targetLayersIDs'));
      ref.putEnumerated(
        stringIDToTypeID('document'),
        stringIDToTypeID('ordinal'),
        stringIDToTypeID('targetEnum')
      );
      desc = executeActionGet(ref);
      list = desc.getList(stringIDToTypeID('targetLayersIDs'));
      for (i = 0; i < list.count; i++) ids.push(list.getReference(i).getIdentifier());
      if (ids.length) return ids;
    } catch (e) {}
    // Never silently reduce a multi-selection to the active layer on older hosts.
    ref = new ActionReference();
    ref.putEnumerated(
      stringIDToTypeID('document'),
      stringIDToTypeID('ordinal'),
      stringIDToTypeID('targetEnum')
    );
    desc = executeActionGet(ref);
    if (
      desc.hasKey(stringIDToTypeID('targetLayers')) &&
      desc.getList(stringIDToTypeID('targetLayers')).count > 1
    )
      throw Error('此 Photoshop 版本无法读取多选图层 ID，请使用导出全部画板。');
    return [source.activeLayer.id];
  }
  function selectLayerId(id, add) {
    var ref = new ActionReference();
    ref.putIdentifier(stringIDToTypeID('layer'), id);
    var d = new ActionDescriptor();
    d.putReference(charIDToTypeID('null'), ref);
    d.putBoolean(stringIDToTypeID('makeVisible'), false);
    if (add)
      d.putEnumerated(
        stringIDToTypeID('selectionModifier'),
        stringIDToTypeID('selectionModifierType'),
        stringIDToTypeID('addToSelection')
      );
    executeAction(charIDToTypeID('slct'), d, DialogModes.NO);
  }

  if (!config) {
    var scope = new Window('dialog', 'GameUI 画板交付');
    scope.add(
      'statictext',
      undefined,
      '支持多选画板：选中的图层会归到所属画板，同一画板仅导出一次。'
    );
    var current = scope.add(
      'checkbox',
      undefined,
      '仅导出当前选中的画板（支持多选；取消勾选导出全部可见画板）'
    );
    current.value = true;
    var row = scope.add('group');
    row.add('button', undefined, '导出', { name: 'ok' });
    row.add('button', undefined, '取消', { name: 'cancel' });
    if (scope.show() !== 1) return;
    selectedOnly = current.value;
  }
  var oldUnits = app.preferences.rulerUnits,
    oldDialogs = app.displayDialogs;
  var out = config
    ? new Folder(config.output)
    : Folder.selectDialog('选择导出位置（将新建交付文件夹）');
  if (!out) return;
  var folder = new Folder(out.fsName + '/GameUI_' + new Date().getTime());
  folder.create();
  var previews = new Folder(folder.fsName + '/previews'),
    assets = new Folder(folder.fsName + '/slices');
  previews.create();
  assets.create();
  var manifest = {
    kind: 'gameui-photoshop-delivery',
    schemaVersion: 1,
    exporterVersion: '1.0.0',
    scope: selectedOnly ? 'selected' : 'full',
    coordinateSpace: 'document-pixels-to-artboard',
    document: source.name,
    artboards: [],
    warnings: []
  };
  function px(v) {
    return Number(v.as('px'));
  }
  function boundsById(id, key) {
    var ref = new ActionReference();
    ref.putIdentifier(stringIDToTypeID('layer'), id);
    var d = executeActionGet(ref);
    var b = d.getObjectValue(stringIDToTypeID(key || 'bounds'));
    return [
      b.getUnitDoubleValue(stringIDToTypeID('left')),
      b.getUnitDoubleValue(stringIDToTypeID('top')),
      b.getUnitDoubleValue(stringIDToTypeID('right')),
      b.getUnitDoubleValue(stringIDToTypeID('bottom'))
    ];
  }
  function bounds(l) {
    return boundsById(l.id, 'bounds');
  }
  function frameBounds(l) {
    try {
      return boundsById(l.id, 'boundsNoEffects');
    } catch (e) {
      return bounds(l);
    }
  }
  function contentAnchor(l, path) {
    if (!l.visible || /^-slice-/i.test(l.name)) return null;
    if (l.typename !== 'LayerSet') return { layer: l, path: path };
    for (var i = 0; i < l.layers.length; i++) {
      var found = contentAnchor(l.layers[i], path.concat([i]));
      if (found) return found;
    }
    return null;
  }
  function contentAnchors(l, path, area, found) {
    if (found.length >= 32 || !l.visible || /^-slice-/i.test(l.name)) return;
    if (l.typename === 'LayerSet') {
      for (var i = 0; i < l.layers.length; i++)
        contentAnchors(l.layers[i], path.concat([i]), area, found);
      return;
    }
    var b = bounds(l);
    if (
      b[2] > b[0] &&
      b[3] > b[1] &&
      b[0] < area[2] &&
      b[2] > area[0] &&
      b[1] < area[3] &&
      b[3] > area[1]
    )
      found.push({ layer: l, path: path, source: b });
  }
  function atPath(l, path) {
    for (var i = 0; i < path.length; i++) l = l.layers[path[i]];
    return l;
  }
  function rect(l) {
    var ref = new ActionReference();
    ref.putIdentifier(stringIDToTypeID('layer'), l.id);
    var d = executeActionGet(ref);
    if (
      !d.hasKey(stringIDToTypeID('artboardEnabled')) ||
      !d.getBoolean(stringIDToTypeID('artboardEnabled'))
    )
      return null;
    var a = d
      .getObjectValue(stringIDToTypeID('artboard'))
      .getObjectValue(stringIDToTypeID('artboardRect'));
    return [
      a.getDouble(stringIDToTypeID('left')),
      a.getDouble(stringIDToTypeID('top')),
      a.getDouble(stringIDToTypeID('right')),
      a.getDouble(stringIDToTypeID('bottom'))
    ];
  }
  function clean(n) {
    return (
      n
        .replace(/^-(h|s|l|e)-/i, '')
        .replace(/[\\\/:*?"<>|\x00-\x1f]/g, '_')
        .replace(/^\.+|\.+$/g, '_')
        .substr(0, 90) || 'slice'
    );
  }
  function encode(v) {
    if (v === null) return 'null';
    if (typeof v === 'string')
      return (
        '"' +
        v
          .replace(/\\/g, '\\\\')
          .replace(/"/g, '\\"')
          .replace(/\r/g, '\\r')
          .replace(/\n/g, '\\n')
          .replace(/\t/g, '\\t')
          .replace(/[\x00-\x1f]/g, function (c) {
            return '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4);
          }) +
        '"'
      );
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    var a = [],
      k;
    if (v instanceof Array) {
      for (k = 0; k < v.length; k++) a.push(encode(v[k]));
      return '[' + a.join(',') + ']';
    }
    for (k in v) if (v.hasOwnProperty(k)) a.push(encode(k) + ':' + encode(v[k]));
    return '{' + a.join(',') + '}';
  }
  function write(name, text) {
    var f = new File(folder.fsName + '/' + name);
    f.encoding = 'UTF8';
    if (!f.open('w')) throw Error('无法写入文件 ' + name);
    f.write(text);
    f.close();
  }
  function hideGuides(l) {
    if (l.typename === 'LayerSet')
      for (var i = 0; i < l.layers.length; i++) {
        var c = l.layers[i];
        if (/^-slice-/i.test(c.name)) c.visible = false;
        else hideGuides(c);
      }
  }
  function rasterizeBoard(copy) {
    try {
      var ref = new ActionReference();
      ref.putIdentifier(stringIDToTypeID('layer'), copy.id);
      var desc = new ActionDescriptor();
      desc.putReference(charIDToTypeID('null'), ref);
      executeAction(stringIDToTypeID('ungroupLayersEvent'), desc, DialogModes.NO);
    } catch (e) {
      throw Error('无法转换画板副本，请确认 Photoshop 支持画板导出：' + e.message);
    }
  }
  function render(layer, area, file, isBoard, paddedWidth, paddedHeight, paddingLeft, paddingTop) {
    var w = Math.round(area[2] - area[0]),
      h = Math.round(area[3] - area[1]);
    if (w <= 0 || h <= 0 || w * h > 40000000)
      throw Error('导出区域无效或超过4000万像素：' + layer.name);
    app.activeDocument = source;
    var anchor = contentAnchor(layer, []),
      sourceAnchor = anchor ? bounds(anchor.layer) : null,
      temp = null,
      rasterFile = null,
      candidates = [];
    if (isBoard) contentAnchors(layer, [], area, candidates);
    try {
      temp = app.documents.add(
        UnitValue(w, 'px'),
        UnitValue(h, 'px'),
        source.resolution,
        'GameUI export',
        NewDocumentMode.RGB,
        DocumentFill.TRANSPARENT
      );
      app.activeDocument = source;
      var copy = layer.duplicate(temp, ElementPlacement.PLACEATBEGINNING);
      app.activeDocument = temp;
      copy.visible = true;
      hideGuides(copy);
      temp.rulerOrigin = [UnitValue(0, 'px'), UnitValue(0, 'px')];
      var anchorId = anchor ? atPath(copy, anchor.path).id : null;
      for (var ai = 0; ai < candidates.length; ai++)
        candidates[ai].copyId = atPath(copy, candidates[ai].path).id;
      // Artboard duplication/ungrouping may resize the document and move its origin.
      // Measure a real content layer AFTER those operations; artboard bounds are not a content anchor.
      if (isBoard) rasterizeBoard(copy);
      var placedAnchor = anchorId !== null ? boundsById(anchorId, 'bounds') : null;
      if (isBoard && candidates.length) {
        var votes = {},
          best = null;
        for (var ai = 0; ai < candidates.length; ai++) {
          var candidate = candidates[ai],
            sb = candidate.source,
            pb = boundsById(candidate.copyId, 'bounds');
          if (
            Math.abs(sb[2] - sb[0] - (pb[2] - pb[0])) > 1 ||
            Math.abs(sb[3] - sb[1] - (pb[3] - pb[1])) > 1
          )
            continue;
          var dx = Math.round(pb[0] - sb[0]),
            dy = Math.round(pb[1] - sb[1]),
            key = dx + ',' + dy;
          if (!votes[key]) votes[key] = { count: 0, source: sb, placed: pb };
          votes[key].count++;
          if (!best || votes[key].count > best.count) best = votes[key];
        }
        if (!best) throw Error('画板副本的内容边界异常，无法确认导出坐标，请检查智能对象或蒙版');
        sourceAnchor = best.source;
        placedAnchor = best.placed;
      }

      // Crop the destination window rather than transforming its layers. This works
      // with locked, empty, vector and adjustment layers without invoking Transform.
      temp.rulerOrigin = [UnitValue(0, 'px'), UnitValue(0, 'px')];
      var cropLeft =
        sourceAnchor && placedAnchor ? Math.round(placedAnchor[0] - sourceAnchor[0] + area[0]) : 0;
      var cropTop =
        sourceAnchor && placedAnchor ? Math.round(placedAnchor[1] - sourceAnchor[1] + area[1]) : 0;
      temp.crop([
        UnitValue(cropLeft, 'px'),
        UnitValue(cropTop, 'px'),
        UnitValue(cropLeft + w, 'px'),
        UnitValue(cropTop + h, 'px')
      ]);
      var options = new ExportOptionsSaveForWeb();
      options.format = SaveDocumentType.PNG;
      options.PNG8 = false;
      options.transparency = true;
      options.interlaced = false;
      options.includeProfile = false;
      // Freeze the cropped visible pixels before expanding the canvas. Live glow,
      // masks and pixels outside a non-destructive crop must not enter the padding.
      if (paddedWidth && paddedHeight && (paddedWidth !== w || paddedHeight !== h)) {
        if (paddedWidth * paddedHeight > 40000000) throw Error('补齐后的切图超过4000万像素');
        rasterFile = new File(folder.fsName + '/.padding_' + layer.id + '.png');
        temp.exportDocument(rasterFile, ExportType.SAVEFORWEB, options);
        temp.close(SaveOptions.DONOTSAVECHANGES);
        temp = null;
        temp = app.open(rasterFile);
        if (temp.activeLayer.isBackgroundLayer) temp.activeLayer.isBackgroundLayer = false;
        if (paddingLeft || paddingTop)
          temp.resizeCanvas(
            UnitValue(w + paddingLeft, 'px'),
            UnitValue(h + paddingTop, 'px'),
            AnchorPosition.BOTTOMRIGHT
          );
        temp.resizeCanvas(
          UnitValue(paddedWidth, 'px'),
          UnitValue(paddedHeight, 'px'),
          AnchorPosition.TOPLEFT
        );
      }
      temp.exportDocument(file, ExportType.SAVEFORWEB, options);
    } catch (e) {
      throw Error(
        (isBoard ? '画板预览' : '独立切图') +
          '「' +
          layer.name +
          '」导出失败：' +
          e.message +
          '（脚本 v3.8）'
      );
    } finally {
      if (temp) {
        app.activeDocument = temp;
        temp.close(SaveOptions.DONOTSAVECHANGES);
      }
      if (rasterFile)
        try {
          rasterFile.remove();
        } catch (ignored) {}
      app.activeDocument = source;
    }
  }

  function rgbHex(c) {
    var parts = [];
    for (var i = 0; i < 3; i++) {
      var n = Math.max(0, Math.min(255, Math.round(c[i]))).toString(16);
      parts.push(n.length < 2 ? '0' + n : n);
    }
    return '#' + parts.join('');
  }
  function rgbDescriptor(d) {
    return rgbHex([
      d.getDouble(stringIDToTypeID('red')),
      d.getDouble(stringIDToTypeID('green')),
      d.getDouble(stringIDToTypeID('blue'))
    ]);
  }
  function descriptorPx(d, key) {
    var value = d.getUnitDoubleValue(stringIDToTypeID(key));
    try {
      var unit = d.getUnitDoubleType(stringIDToTypeID(key));
      if (unit === stringIDToTypeID('pointsUnit') || unit === charIDToTypeID('#Pnt'))
        value = (value * source.resolution) / 72;
    } catch (ignored) {}
    return value;
  }
  function textInfo(l, board) {
    var ti;
    try {
      ti = l.textItem;
      if (!ti || typeof ti.contents !== 'string') return null;
    } catch (ignored) {
      return null;
    }
    var area = bounds(l),
      x = Math.max(0, Math.floor(area[0] - board.area[0])),
      y = Math.max(0, Math.floor(area[1] - board.area[1])),
      right = Math.min(
        Math.round(board.area[2] - board.area[0]),
        Math.ceil(area[2] - board.area[0])
      ),
      bottom = Math.min(
        Math.round(board.area[3] - board.area[1]),
        Math.ceil(area[3] - board.area[1])
      );
    if (right <= x || bottom <= y) return null;
    var t = {
        layerId: l.id,
        text: ti.contents.replace(/\r/g, '\n'),
        x: x,
        y: y,
        width: right - x,
        height: bottom - y,
        font: '',
        fontSize: 0,
        color: '#ffffff',
        strokeWidth: null,
        strokeColor: '',
        textStyles: [],
        note: 'PS 文字图层：' + l.name
      },
      d = null;
    try {
      t.font = ti.font;
      t.fontSize = (Number(ti.size.as('pt')) * source.resolution) / 72;
      t.color = '#' + ti.color.rgb.hexValue;
    } catch (ignored) {
      t.note += '\n部分文字属性无法从 DOM 读取';
    }
    try {
      var ref = new ActionReference();
      ref.putIdentifier(stringIDToTypeID('layer'), l.id);
      d = executeActionGet(ref);
      var tk = d.getObjectValue(stringIDToTypeID('textKey')),
        scale = 1;
      if (tk.hasKey(stringIDToTypeID('transform'))) {
        var tr = tk.getObjectValue(stringIDToTypeID('transform'));
        scale = Math.sqrt(
          Math.pow(tr.getDouble(stringIDToTypeID('xy')), 2) +
            Math.pow(tr.getDouble(stringIDToTypeID('yy')), 2)
        );
      }
      var ranges = tk.getList(stringIDToTypeID('textStyleRange'));
      for (var ri = 0; ri < ranges.count; ri++) {
        var range = ranges.getObjectValue(ri),
          style = range.getObjectValue(stringIDToTypeID('textStyle')),
          entry = {
            from: range.getInteger(stringIDToTypeID('from')),
            to: range.getInteger(stringIDToTypeID('to')),
            font: t.font,
            fontSize: t.fontSize,
            color: t.color
          };
        if (style.hasKey(stringIDToTypeID('fontPostScriptName')))
          entry.font = style.getString(stringIDToTypeID('fontPostScriptName'));
        if (style.hasKey(stringIDToTypeID('size')))
          entry.fontSize = descriptorPx(style, 'size') * scale;
        if (style.hasKey(stringIDToTypeID('color')))
          entry.color = rgbDescriptor(style.getObjectValue(stringIDToTypeID('color')));
        entry.to = Math.min(entry.to, t.text.length + 1);
        if (entry.from < t.text.length) t.textStyles.push(entry);
      }
      if (t.textStyles.length) {
        t.font = t.textStyles[0].font;
        t.fontSize = t.textStyles[0].fontSize;
        t.color = t.textStyles[0].color;
      } else t.fontSize *= scale;
    } catch (ignored) {
      t.note += '\n样式段或变换未完整解析，显示文字图层基础样式';
    }
    try {
      if (!d) throw Error('no descriptor');
      t.strokeWidth = 0;
      if (
        d.hasKey(stringIDToTypeID('layerFXVisible')) &&
        !d.getBoolean(stringIDToTypeID('layerFXVisible'))
      )
        return t;
      if (d.hasKey(stringIDToTypeID('layerEffects'))) {
        var fx = d.getObjectValue(stringIDToTypeID('layerEffects')),
          stroke = null;
        if (fx.hasKey(stringIDToTypeID('frameFX')))
          stroke = fx.getObjectValue(stringIDToTypeID('frameFX'));
        if (fx.hasKey(stringIDToTypeID('frameFXMulti'))) {
          var list = fx.getList(stringIDToTypeID('frameFXMulti'));
          if (list.count) {
            stroke = list.getObjectValue(0);
            t.note += '\n存在多重描边，仅显示第一道；请在 PS 核对其他描边';
          }
        }
        if (
          stroke &&
          (!stroke.hasKey(stringIDToTypeID('enabled')) ||
            stroke.getBoolean(stringIDToTypeID('enabled')))
        ) {
          t.strokeWidth = descriptorPx(stroke, 'size');
          if (stroke.hasKey(stringIDToTypeID('color')))
            t.strokeColor = rgbDescriptor(stroke.getObjectValue(stringIDToTypeID('color')));
          else t.note += '\n非纯色描边，请在 PS 核对';
        }
        if (fx.hasKey(stringIDToTypeID('gradientFill')) || fx.hasKey(stringIDToTypeID('solidFill')))
          t.note += '\n包含颜色叠加或渐变效果，颜色字段为基础文字填色';
      }
    } catch (ignored) {
      t.strokeWidth = null;
      t.note += '\n描边效果未能读取，请手动确认';
    }
    t.fontSize = Math.round(t.fontSize * 1000) / 1000;
    for (var si = 0; si < t.textStyles.length; si++)
      t.textStyles[si].fontSize = Math.round(t.textStyles[si].fontSize * 1000) / 1000;
    return t;
  }
  function collectLayers(layer, board, items) {
    if (!layer.visible || /^-(x|slice)-/i.test(layer.name)) return;
    if (layer.typename === 'LayerSet') {
      for (var n = 0; n < layer.layers.length; n++) collectLayers(layer.layers[n], board, items);
      return;
    }
    if (layer.kind === LayerKind.TEXT) return;
    var r = bounds(layer),
      a = board.area,
      x = Math.max(a[0], Math.floor(r[0])),
      y = Math.max(a[1], Math.floor(r[1])),
      right = Math.min(a[2], Math.ceil(r[2])),
      bottom = Math.min(a[3], Math.ceil(r[3]));
    if (right > x && bottom > y)
      items.push({
        layerId: layer.id,
        name: layer.name,
        x: x - a[0],
        y: y - a[1],
        width: right - x,
        height: bottom - y
      });
  }
  function collectTexts(l, board, items) {
    if (!l.visible || /^-x-/i.test(l.name) || /^-slice-/i.test(l.name)) return;
    if (l.typename === 'LayerSet') {
      for (var j = 0; j < l.layers.length; j++) collectTexts(l.layers[j], board, items);
    } else {
      var t = textInfo(l, board);
      if (t) items.push(t);
    }
  }

  function scan(l, board, entries, hidden) {
    hidden = hidden || !l.visible;
    if (hidden || /^-x-/i.test(l.name)) {
      if (/^-[hsle]-/i.test(l.name)) manifest.warnings.push('已跳过隐藏或忽略的切图：' + l.name);
      return;
    }
    if (/^-slice-/i.test(l.name)) return;
    if (/^-[le]-/i.test(l.name))
      throw Error('发现旧版切图标记 ' + l.name + '，请用蓝湖重新标记为 -h- 或 -s- 后导出。');
    if (/^-[hs]-/i.test(l.name)) {
      var frame = /^-s-/i.test(l.name),
        b = null;
      if (frame) {
        if (l.typename !== 'LayerSet') throw Error('框选切图必须为图层组：' + l.name);
        var found = 0;
        for (var j = 0; j < l.layers.length; j++)
          if (/^-slice-/i.test(l.layers[j].name)) {
            b = frameBounds(l.layers[j]);
            found++;
          }
        if (found !== 1) throw Error('框选切图需且只能有一个 -slice- 矩形：' + l.name);
      } else b = bounds(l);
      b = [Math.floor(b[0]), Math.floor(b[1]), Math.ceil(b[2]), Math.ceil(b[3])];
      var n = clean(l.name),
        file = 'slices/' + board.id + '/' + n + '_' + l.id + '.png';
      var dest = new Folder(folder.fsName + '/slices/' + board.id);
      if (!dest.exists) dest.create();
      var contentWidth = b[2] - b[0],
        contentHeight = b[3] - b[1],
        exportWidth = frame ? contentWidth : Math.ceil(contentWidth / 4) * 4,
        exportHeight = frame ? contentHeight : Math.ceil(contentHeight / 4) * 4;
      var paddingLeft = frame ? 0 : Math.floor((exportWidth - contentWidth) / 2),
        paddingTop = frame ? 0 : Math.floor((exportHeight - contentHeight) / 2);
      render(
        l,
        b,
        new File(folder.fsName + '/' + file),
        false,
        exportWidth,
        exportHeight,
        paddingLeft,
        paddingTop
      );
      var entry = {
        name: n,
        file: file,
        x: b[0] - board.area[0] - paddingLeft,
        y: b[1] - board.area[1] - paddingTop,
        width: exportWidth,
        height: exportHeight,
        layerId: l.id,
        mode: frame ? 'frame' : 'tight'
      };
      if (!frame) {
        entry.contentWidth = contentWidth;
        entry.contentHeight = contentHeight;
        entry.paddingLeft = paddingLeft;
        entry.paddingTop = paddingTop;
        entry.paddingRight = exportWidth - contentWidth - paddingLeft;
        entry.paddingBottom = exportHeight - contentHeight - paddingTop;
      }
      entries.push(entry);
      return; // Parent slice includes descendants; never double-export child markers.
    }
    if (l.typename === 'LayerSet')
      for (var i = 0; i < l.layers.length; i++) scan(l.layers[i], board, entries, hidden);
  }
  try {
    app.preferences.rulerUnits = Units.PIXELS;
    app.displayDialogs = DialogModes.NO;
    var boards = [];
    function collect(l) {
      var r = rect(l);
      if (r) {
        if (l.visible) boards.push({ layer: l, area: r, id: String(l.id) });
        return;
      }
      if (l.typename === 'LayerSet') for (var i = 0; i < l.layers.length; i++) collect(l.layers[i]);
    }
    for (var i = 0; i < source.layers.length; i++) collect(source.layers[i]);
    if (config && config.artboardIds) {
      var requested = {};
      for (var qi = 0; qi < config.artboardIds.length; qi++)
        requested[String(config.artboardIds[qi])] = true;
      var subset = [];
      for (var qi = 0; qi < boards.length; qi++)
        if (requested[boards[qi].id]) subset.push(boards[qi]);
      boards = subset;
    }
    if (selectedOnly) {
      var owners = {},
        byLayer = {},
        matched = {},
        unmatched = 0;
      function mapOwners(l, owner) {
        var a = rect(l);
        if (a) owner = String(l.id);
        byLayer[String(l.id)] = owner;
        if (l.typename === 'LayerSet')
          for (var j = 0; j < l.layers.length; j++) mapOwners(l.layers[j], owner);
      }
      for (var j = 0; j < source.layers.length; j++) mapOwners(source.layers[j], null);
      for (var j = 0; j < originalSelection.length; j++) {
        var owner = byLayer[String(originalSelection[j])];
        if (owner) owners[owner] = true;
        else unmatched++;
      }
      var chosen = [];
      for (var j = 0; j < boards.length; j++)
        if (owners[boards[j].id]) {
          chosen.push(boards[j]);
          matched[boards[j].id] = true;
        }
      for (var owner in owners)
        if (owners.hasOwnProperty(owner) && !matched[owner])
          manifest.warnings.push('已跳过隐藏的所选画板 ID：' + owner);
      if (unmatched) manifest.warnings.push('有 ' + unmatched + ' 个所选图层不在画板内，已跳过。');
      boards = chosen;
      if (!boards.length)
        throw Error('所选图层不属于可见画板，请选中一个或多个画板，或取消勾选以导出全部。');
    }
    if (!boards.length) throw Error('未找到可见画板，请先在 Photoshop 创建画板。');
    for (var i = 0; i < boards.length; i++) {
      var b = boards[i],
        a = {
          id: b.id,
          name: b.layer.name,
          preview: 'previews/' + b.id + '.png',
          x: b.area[0],
          y: b.area[1],
          width: Math.round(b.area[2] - b.area[0]),
          height: Math.round(b.area[3] - b.area[1]),
          slices: [],
          texts: [],
          layers: []
        };
      collectLayers(b.layer, b, a.layers);
      collectTexts(b.layer, b, a.texts);
      scan(b.layer, b, a.slices, false);
      render(b.layer, b.area, new File(folder.fsName + '/' + a.preview), true);
      manifest.artboards.push(a);
    }
    write('manifest.json', encode(manifest));
    write(
      'README.txt',
      'GameUI Hub Photoshop delivery\n在网页点击“导入 PS 画板交付”，选择本文件夹。PSB 原文件不需上传。\n'
    );
    if (!config)
      alert(
        '导出完成：' +
          manifest.artboards.length +
          ' 个画板。' +
          (manifest.warnings.length ? '\n提示：' + manifest.warnings.join('\n') : '') +
          '\n' +
          folder.fsName +
          '\n请在网页导入整个交付文件夹。'
      );
  } catch (e) {
    write('EXPORT_FAILED.txt', String(e.message));
    if (!config) alert('导出未完成，不要导入该文件夹：\n' + e.message);
    else throw e;
  } finally {
    app.preferences.rulerUnits = oldUnits;
    app.displayDialogs = oldDialogs;
    app.activeDocument = source;
    try {
      for (var j = 0; j < originalSelection.length; j++) selectLayerId(originalSelection[j], j > 0);
      selectLayerId(originalLayer.id, true);
    } catch (ignored) {}
  }
})();
