import { layerMetadata } from './layers.js';
import { readDesignScale } from './design-scale.js';
import { readSource } from './source.js';
import { textMetadata } from './text-metadata.js';
import { parentPort, workerData } from 'node:worker_threads';
import { unzipSync, strFromU8 } from 'fflate';
import { createHash } from 'node:crypto';
import { openImage } from '../infra/image.js';
async function parse() {
  const archive = new Uint8Array(
    workerData.archive.buffer,
    workerData.archive.byteOffset,
    workerData.archive.byteLength
  );
  const seen = new Set();
  const headers = unzipSync(archive, {
    filter: (f) => {
      const p = f.name.split('/');
      if (
        f.name.includes('\\') ||
        f.name.startsWith('/') ||
        p.includes('..') ||
        /[\x00-\x1f:]/.test(f.name) ||
        f.name.length > 240
      )
        throw Error('交付包路径无效');
      const key = f.name.toLowerCase();
      if (seen.has(key)) throw Error('交付包路径重复');
      seen.add(key);
      return /(^|\/)manifest\.json$/.test(f.name);
    }
  });
  if ([...seen].some((n) => /(^|\/)export_failed\.txt$/.test(n)))
    throw Error('Photoshop 导出未完成，请重新导出');
  const manifests = Object.keys(headers);
  if (manifests.length !== 1) throw Error('交付包需要唯一 manifest.json');
  const manifestPath = manifests[0],
    prefix = manifestPath.slice(0, -13);
  const m = JSON.parse(strFromU8(headers[manifestPath]).replace(/^\uFEFF/, ''));
  if (
    m.kind !== 'gameui-photoshop-delivery' ||
    ![1, 2].includes(m.schemaVersion) ||
    typeof m.document !== 'string' ||
    !m.document ||
    m.document.length > 120 ||
    !Array.isArray(m.artboards) ||
    !m.artboards.length
  )
    throw Error('不是有效的 GameUI Photoshop 交付包');
  const native = m.schemaVersion === 2;
  const designScale = native ? readDesignScale(m.designScale) : undefined;
  if (native) {
    if (typeof m.documentId !== 'string' || !m.documentId.trim() || m.documentId.length > 256)
      throw Error('插件包缺少有效的文档标识');
    if (!['selected', 'layers', 'full'].includes(m.scope)) throw Error('插件包的投递范围无效');
  }
  if (!native && workerData.deferSource) return { needsSource: true };
  const { layers: sourceLayers, preview: sourcePreview } = await readSource(workerData.source);
  if (!native && m.scope !== undefined && !['selected', 'full'].includes(m.scope))
    throw Error('交付清单中的 scope 无效');
  const required = new Set();
  for (const board of m.artboards) {
    if (board.preview !== undefined) required.add(prefix + board.preview);
    for (const slice of board.slices ?? []) required.add(prefix + slice.file);
  }
  const entries = unzipSync(archive, { filter: (file) => required.has(file.name) });
  parentPort.postMessage({ progress: 15 });
  const totalImages = m.artboards.reduce(
    (n, b) => n + Number(b.preview !== undefined) + b.slices.length,
    0
  );
  let completedImages = 0,
    lastProgress = 15;
  const image = async (file) => {
    if (
      typeof file !== 'string' ||
      file.split('/').includes('..') ||
      file.startsWith('/') ||
      file.includes('\\')
    )
      throw Error('图片路径无效');
    const bytes = entries[prefix + file];
    if (!bytes) throw Error('图片缺失：' + file);
    const meta = await openImage(bytes).metadata();
    if (meta.format !== 'png') throw Error('交付图片必须为 PNG');
    const percent = 15 + Math.floor((75 * ++completedImages) / totalImages);
    if (percent > lastProgress) {
      lastProgress = percent;
      parentPort.postMessage({ progress: percent });
    }
    return { bytes, meta };
  };
  const previewWarnings = [],
    artboards = [],
    boardIds = new Set();
  for (const b of m.artboards) {
    if (
      typeof b.id !== 'string' ||
      (!/^\d+$/.test(b.id) &&
        !(native && b.id === 'image' && (m.artboards.length === 1 || m.scope === 'full'))) ||
      boardIds.has(b.id) ||
      typeof b.name !== 'string' ||
      !b.name.trim() ||
      b.name.length > 120 ||
      !Array.isArray(b.slices)
    )
      throw Error('画板信息无效或重复');
    boardIds.add(b.id);
    if (
      b.sliceGuides !== undefined &&
      (!Array.isArray(b.sliceGuides) ||
        !b.sliceGuides.every((id) => Number.isSafeInteger(id) && id > 0))
    )
      throw Error('切图框图层编号无效');
    const sliceOnly =
      native && m.scope === 'layers' && b.preview === undefined && b.slices.length > 0;
    if (![b.width, b.height].every((n) => Number.isSafeInteger(n) && n > 0))
      throw Error('画板尺寸无效');
    const preview = sliceOnly ? null : await image(b.preview);
    if (preview && (preview.meta.width !== b.width || preview.meta.height !== b.height))
      throw Error('画板预览尺寸与清单不一致');
    if (preview?.meta.hasAlpha) {
      const stats = await openImage(preview.bytes).toColourspace('srgb').ensureAlpha().stats();
      if (stats.channels[3].max === 0)
        previewWarnings.push(
          '画板「' +
            b.name +
            '」的预览完全透明。请确认源画板是否为空，源稿有内容时请用 GameUI 交付插件重新导出。'
        );
    }
    const slices = [],
      paths = new Set();
    for (const s of b.slices) {
      if (
        !['tight', 'frame'].includes(s.mode) ||
        !Number.isSafeInteger(s.layerId) ||
        s.layerId <= 0 ||
        typeof s.name !== 'string' ||
        !s.name ||
        s.name.length > 120
      )
        throw Error('切图标记信息无效');
      for (const k of ['x', 'y', 'width', 'height'])
        if (!Number.isInteger(s[k])) throw Error('切图坐标尺寸无效');
      let paddingLeft = 0,
        paddingTop = 0,
        paddingRight = 0,
        paddingBottom = 0;
      if (
        s.contentWidth !== undefined ||
        s.contentHeight !== undefined ||
        s.paddingRight !== undefined ||
        s.paddingBottom !== undefined ||
        s.paddingLeft !== undefined ||
        s.paddingTop !== undefined
      ) {
        if (
          s.mode !== 'tight' ||
          !Number.isInteger(s.contentWidth) ||
          !Number.isInteger(s.contentHeight) ||
          s.contentWidth <= 0 ||
          s.contentHeight <= 0 ||
          s.width % 4 ||
          s.height % 4 ||
          s.width !== Math.ceil(s.contentWidth / 4) * 4 ||
          s.height !== Math.ceil(s.contentHeight / 4) * 4 ||
          !Number.isInteger(s.paddingRight) ||
          !Number.isInteger(s.paddingBottom) ||
          s.paddingRight < 0 ||
          s.paddingBottom < 0
        )
          throw Error('紧贴切图补齐信息无效：' + s.name);
        paddingLeft = s.paddingLeft ?? 0;
        paddingTop = s.paddingTop ?? 0;
        paddingRight = s.paddingRight;
        paddingBottom = s.paddingBottom;
        if (
          !Number.isInteger(paddingLeft) ||
          !Number.isInteger(paddingTop) ||
          paddingLeft < 0 ||
          paddingTop < 0 ||
          paddingLeft + paddingRight !== s.width - s.contentWidth ||
          paddingTop + paddingBottom !== s.height - s.contentHeight
        )
          throw Error('切图补边总量无效：' + s.name);
        if (
          (s.paddingLeft !== undefined || s.paddingTop !== undefined) &&
          (paddingLeft !== Math.floor((s.width - s.contentWidth) / 2) ||
            paddingTop !== Math.floor((s.height - s.contentHeight) / 2))
        )
          throw Error('紧贴切图未按整数像素居中：' + s.name);
      }
      if (
        s.x + paddingLeft < 0 ||
        s.y + paddingTop < 0 ||
        s.width <= 0 ||
        s.height <= 0 ||
        s.x + s.width - paddingRight > b.width ||
        s.y + s.height - paddingBottom > b.height
      )
        throw Error('切图超出画板，请先调整 Photoshop 中的切图范围：' + s.name);
      if (
        native &&
        s.center &&
        (![s.center.x, s.center.y].every(Number.isFinite) ||
          s.center.x < 0 ||
          s.center.y < 0 ||
          s.center.x > s.width ||
          s.center.y > s.height)
      )
        throw Error('切图中心点无效');
      const img = await image(s.file);
      if (img.meta.width !== s.width || img.meta.height !== s.height)
        throw Error('切图实际尺寸与清单不一致：' + s.name);
      if (paddingLeft || paddingTop || paddingRight || paddingBottom) {
        const raw = await openImage(img.bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer();
        for (let y = 0; y < s.height; y++)
          for (let x = 0; x < s.width; x++)
            if (
              (x < paddingLeft ||
                y < paddingTop ||
                x >= s.width - paddingRight ||
                y >= s.height - paddingBottom) &&
              raw[(y * s.width + x) * 4 + 3] !== 0
            )
              throw Error('切图补齐区域必须透明：' + s.name);
      }
      const exportPath = s.file.replace(/^slices\//, '');
      if (paths.has(exportPath.toLowerCase())) throw Error('切图路径重复');
      paths.add(exportPath.toLowerCase());
      slices.push({
        ...s,
        bytes: img.bytes,
        path: exportPath,
        sha256: createHash('sha256').update(img.bytes).digest('hex')
      });
    }
    if (
      (b.x !== undefined || b.y !== undefined) &&
      (!Number.isFinite(b.x) ||
        !Number.isFinite(b.y) ||
        Math.abs(b.x) > 10000000 ||
        Math.abs(b.y) > 10000000)
    )
      throw Error('画板位置无效');
    artboards.push({
      id: b.id,
      name: b.name,
      ...(native && b.inspectMarkedOnly === true && { inspectMarkedOnly: true }),
      ...(native && b.sliceGuides && { sliceGuides: b.sliceGuides }),
      x: b.x ?? null,
      y: b.y ?? null,
      width: b.width,
      height: b.height,
      preview: preview?.bytes,
      layers: layerMetadata(b.layers ?? sourceLayers.get(b.id) ?? [], b.width, b.height, native),
      slices,
      texts: (() => {
        if (b.texts === undefined) return [];
        if (!Array.isArray(b.texts)) throw Error('文字图层数量无效');
        const ids = new Set();
        return b.texts.map((t) => {
          if (!Number.isSafeInteger(t.layerId) || t.layerId <= 0 || ids.has(t.layerId))
            throw Error('文字图层 ID 无效或重复');
          ids.add(t.layerId);
          if (
            !['x', 'y', 'width', 'height'].every((k) => Number.isSafeInteger(t[k])) ||
            t.x < 0 ||
            t.y < 0 ||
            t.width <= 0 ||
            t.height <= 0 ||
            t.x + t.width > b.width ||
            t.y + t.height > b.height
          )
            throw Error('文字范围超出画板');
          if (
            !Number.isFinite(t.fontSize) ||
            t.fontSize < 0 ||
            !/^#[0-9a-f]{6}$/i.test(t.color || '')
          )
            throw Error('文字样式无效');
          return {
            layerId: t.layerId,
            name: native ? String(t.name || '文字') : 'text_' + t.layerId,
            ...(native
              ? {
                  ...(t.styleDetails &&
                    typeof t.styleDetails === 'object' && { styleDetails: t.styleDetails }),
                  parentId: t.parentId,
                  depth: t.depth,
                  ...(Number.isFinite(t.opacity) &&
                    t.opacity >= 0 &&
                    t.opacity <= 1 && { opacity: t.opacity }),
                  hidden: !!t.hidden,
                  zOrder: t.zOrder,
                  alignment: String(t.alignment || '')
                }
              : {}),
            type: 'text',
            x: t.x,
            y: t.y,
            width: t.width,
            height: t.height,
            font: String(t.font || '').slice(0, 120),
            fontSize: t.fontSize,
            color: t.color,
            radius: 0,
            note: String(t.note || '').slice(0, 2000),
            ...textMetadata(t)
          };
        });
      })()
    });
  }
  const warnings = (Array.isArray(m.warnings) ? m.warnings.map(String) : []).concat(
    previewWarnings
  );
  if (m.coordinateSpace !== 'document-pixels-to-artboard')
    warnings.unshift(
      '此包缺少画板坐标标记，内容可能偏移。请使用 GameUI 交付插件重新导出并追加版本。'
    );
  return {
    documentId: native ? m.documentId : null,
    designScale,
    document: m.document,
    sourcePreview,
    coverBoard: boardIds.has(m.coverBoard)
      ? m.coverBoard
      : m.scope === 'layers'
        ? null
        : artboards[0]?.id,
    scope: m.scope ?? null,
    artboards,
    warnings
  };
}
try {
  parentPort.postMessage(await parse());
} catch (e) {
  parentPort.postMessage({ error: e.message });
}
