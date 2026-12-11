import { canvasPng } from '../assets/canvas.js';
import { checkDraftAnnotations, saveDraft } from './edit-draft.js';
import { checkPluginDestination, importGroup } from '../documents/groups.js';
import { checkBoardTarget, installBoardIdentity, readBoardIdentity } from './board-identity.js';
import { installBoardRemovals } from './board-removals.js';
import { createDocument } from '../documents/documents.js';
import { safePath } from '../assets/asset-path.js';
import { applyBoardScales } from './design-scale.js';
import { isPluginSliceMarked, pluginSliceMode } from './layers.js';
import { fillLegacyBoardFrames } from '../releases/partial-boards.js';
import { uploadDelivery } from './upload.js';
import { runWorker } from '../infra/run-worker.js';
import { sourceName } from './source-name.js';
import { standaloneCache, deliveryDigest } from './parse-cache.js';
import { installSourceReuse, restoreUpload } from './source-reuse.js';
import { pluginImageHashes, restorePluginZip } from './plugin-delta.js';
import { collect } from '../releases/release-removal.js';
import { differences } from '../releases/catalog.js';
import { recordStorageWrites } from '../releases/storage-usage.js';
import { reject, text, digest } from '../infra/storage.js';
import { checkImportScope, outsideBoardMove, outsideBoards } from './import-scope.js';
function importedItems(
  s,
  c,
  doc,
  parsed,
  source,
  prior,
  user,
  note,
  historical,
  writes,
  directPsd,
  matchBoardContent
) {
  const items = [],
    ids = new Set(),
    paths = new Set(),
    previous = prior ? JSON.parse(prior.items) : [],
    selectedBoards =
      prior && ['selected', 'layers'].includes(parsed.scope)
        ? new Set(parsed.artboards.map((b) => b.id))
        : null;
  if (selectedBoards) {
    const error = outsideBoardMove(previous, parsed.artboards, selectedBoards);
    if (error) reject(409, error);
  }
  const baseItems = historical ? new Map(previous.map((i) => [i.kind + ':' + i.key, i])) : null;
  function put(kind, key, bytes, fields) {
    const identity = kind + ':' + key;
    if (ids.has(identity)) reject(400, '同一文档中出现重复的 PS 图层 ID');
    ids.add(identity);
    const hash =
      kind === 'source'
        ? bytes
          ? s.sources.save(
              bytes,
              previous.find((i) => i.kind === 'source')?.version,
              writes,
              source.hash
            )
          : source.hash
        : typeof bytes === 'string'
          ? bytes
          : s.save(bytes, writes);
    const old = baseItems?.get(identity);
    const priorSlice = kind === 'slice' && previous.find((i) => i.kind === kind && i.key === key);
    let metadataChanged =
      priorSlice &&
      (['name', 'path', 'board', 'x', 'y', 'width', 'height'].some(
        (field) => priorSlice[field] !== fields[field]
      ) ||
        (priorSlice.mode !== undefined && priorSlice.mode !== fields.mode) ||
        !!priorSlice.hidden !== !!fields.hidden ||
        priorSlice.center?.x !== fields.center?.x ||
        priorSlice.center?.y !== fields.center?.y);
    // A reparse of the same PSD may now remove visible frame helpers. Source
    // previews belong to versions, so preserve the preview of earlier releases.
    if (kind === 'source' && directPsd && parsed.sourcePreview) {
      const candidate =
        old && c.hash(old) === hash
          ? old.version
          : s.one(
              `SELECT v.id FROM versions v JOIN assets a ON a.id=v.asset
         WHERE a.doc=? AND a.kind='source' AND a.key=? ORDER BY v.number DESC LIMIT 1`,
              doc,
              key
            )?.id;
      const previousPreview =
        candidate && s.one('SELECT hash FROM source_previews WHERE version=?', candidate)?.hash;
      if (previousPreview)
        metadataChanged =
          previousPreview !==
          (typeof parsed.sourcePreview === 'string'
            ? parsed.sourcePreview
            : digest(parsed.sourcePreview));
    }
    const version =
      old &&
      !metadataChanged &&
      s.one('SELECT hash FROM versions WHERE id=?', old.version)?.hash === hash
        ? { id: old.id, version: old.version, number: old.number }
        : c.version(doc, kind, key, hash, user, note, metadataChanged);
    if (priorSlice && typeof priorSlice.libraryHidden === 'boolean')
      fields.libraryHidden = priorSlice.libraryHidden;
    items.push({ ...version, kind, key, ...fields });
  }
  const archiveItem = previous.find((i) => i.kind === 'archive');
  const replacedSlices = new Set();
  if (
    parsed.documentId &&
    archiveItem &&
    archiveItem.documentId !== parsed.documentId &&
    !(parsed.linkedLegacy && !archiveItem.documentId)
  )
    reject(409, '交付包来自其他 Photoshop 文档');
  if (
    parsed.documentId &&
    prior &&
    !archiveItem &&
    !parsed.linkedLegacy &&
    previous.some((i) => i.kind === 'source') &&
    previous.find((i) => i.kind === 'source').name !== parsed.document
  )
    reject(409, '交付包与已有源稿名称不一致');
  for (const b of parsed.artboards) {
    const oldBoard = previous.find((item) => item.kind === 'board' && item.key === b.id);
    let layers = [...b.texts, ...b.layers];
    if (parsed.documentId) {
      if (parsed.scope === 'layers') {
        const guides = new Set(b.sliceGuides);
        const parents = new Set(
          b.slices.filter((slice) => slice.marked === true).map((slice) => slice.layerId)
        );
        // An older plugin may have delivered the guide and the marked group's children separately.
        for (const layer of [...layers].sort((a, b) => a.depth - b.depth)) {
          if (parents.has(layer.parentId)) {
            replacedSlices.add(`${b.id}:${layer.layerId}`);
            parents.add(layer.layerId);
          }
        }
        for (const id of guides) replacedSlices.add(`${b.id}:${id}`);
        if (!b.preview && oldBoard) {
          const order = new Map(
            oldBoard.layers.map((layer, index) => [layer.layerId, layer.zOrder ?? index])
          );
          for (const layer of layers)
            layer.zOrder = order.get(layer.layerId) ?? oldBoard.layers.length;
        }
        const incoming = new Set(layers.map((layer) => layer.layerId));
        layers.push(
          ...(oldBoard?.layers ?? []).filter(
            (layer) => !incoming.has(layer.layerId) && !guides.has(layer.layerId)
          )
        );
      }
      layers.sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0));
      // Exported groups already contain their descendants' appearance.
      const keys = new Set(b.slices.map((slice) => String(slice.layerId)));
      if (parsed.scope === 'layers')
        for (const old of previous)
          if (
            old.kind === 'slice' &&
            old.board === b.id &&
            !replacedSlices.has(`${b.id}:${old.key}`)
          )
            keys.add(old.key);
      const groups = new Set();
      for (const layer of layers) {
        const key = String(layer.layerId);
        if (keys.has(key)) layer.sliceKey = key;
        if (groups.has(layer.parentId)) layer.coveredBySlice = true;
        if (layer.type === 'group' && (layer.coveredBySlice || keys.has(key)))
          groups.add(layer.layerId);
      }
    }
    if (b.preview)
      put('board', b.id, b.preview, {
        name: b.name,
        ...(b.reviewMarkedOnly && { reviewMarkedOnly: true }),
        ...(parsed.documentId &&
          (b.inspectMarkedOnly || parsed.designScale) && { inspectMarkedOnly: true }),
        path: 'previews/' + b.id + '.png',
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        layers
      });
    else if (oldBoard) {
      ids.add('board:' + b.id);
      items.push({ ...oldBoard, name: b.name, layers });
    }
    for (const slice of b.slices) {
      const name = safePath(slice.path);
      if (paths.has(name.toLowerCase())) reject(400, '不同切图导出路径重复');
      paths.add(name.toLowerCase());
      put('slice', String(slice.layerId), slice.bytes, {
        name: slice.name,
        path: name,
        board: b.id,
        ...(!b.preview && {
          boardName: b.name,
          boardWidth: b.width,
          boardHeight: b.height,
          stackOrder: Number.isSafeInteger(slice.stackIndex) ? -slice.stackIndex : slice.zOrder
        }),
        x: slice.x,
        y: slice.y,
        width: slice.width,
        height: slice.height,
        ...(b.reviewMarkedOnly && { marked: slice.marked, mode: slice.mode }),
        ...(slice.hidden === true && { hidden: true }),
        ...(parsed.documentId
          ? {
              marked: isPluginSliceMarked(slice),
              mode: pluginSliceMode(slice),
              center: slice.center ?? { x: slice.width / 2, y: slice.height / 2 },
              sourceBounds: slice.sourceBounds ?? {
                x: slice.x,
                y: slice.y,
                width: slice.width,
                height: slice.height
              },
              padding: {
                left: slice.paddingLeft ?? 0,
                top: slice.paddingTop ?? 0,
                right: slice.paddingRight ?? 0,
                bottom: slice.paddingBottom ?? 0
              },
              webCanvas: slice.webCanvas,
              customCenter: slice.customCenter
            }
          : {})
      });
    }
  }
  if (source) {
    const name = source.originalname;
    put('source', 'source', source.buffer, {
      name,
      path: name,
      hasPreview: !!parsed.sourcePreview
    });
    const version = items.at(-1).version;
    if (parsed.sourcePreview && !s.one('SELECT 1 FROM source_previews WHERE version=?', version))
      s.run(
        'INSERT INTO source_previews VALUES(?,?)',
        version,
        typeof parsed.sourcePreview === 'string'
          ? parsed.sourcePreview
          : s.save(parsed.sourcePreview, writes)
      );
  } else if (prior) {
    const old = previous.find((i) => i.kind === 'source');
    if (old) items.push(old);
  }
  if (selectedBoards) {
    for (const old of previous) {
      if (old.kind === 'source' || old.kind === 'archive' || ids.has(old.kind + ':' + old.key))
        continue;
      if (old.kind === 'slice' && replacedSlices.has(`${old.board}:${old.key}`)) continue;
      if (parsed.scope === 'layers' || outsideBoards(old, selectedBoards)) {
        if (old.kind === 'slice' && paths.has(old.path.toLowerCase()))
          reject(409, '新切图路径与保留画板的切图重名');
        // A manual link for one legacy board cannot establish the origin of its siblings.
        items.push(
          parsed.linkedLegacy && !archiveItem?.documentId && outsideBoards(old, selectedBoards)
            ? { ...old, sourceUnverified: true }
            : old
        );
      }
    }
  }
  if (prior) {
    const oldBoards = new Map(
      previous.filter((i) => i.kind === 'board' && i.packs).map((i) => [i.version, i.packs])
    );
    for (const item of items)
      if (item.kind === 'board' && oldBoards.has(item.version))
        item.packs = oldBoards.get(item.version);
  }
  applyBoardScales(items, previous, parsed);
  if (parsed.zip) {
    // ZIP timestamps and manifest serialization can change on an identical export.
    if (
      matchBoardContent &&
      archiveItem &&
      !Object.values(
        differences(
          previous.filter((i) => i.kind !== 'archive'),
          items
        )
      ).some((list) => list.length)
    )
      return { items: previous, unchanged: true };
    put('archive', 'delivery', parsed.zip, {
      name: parsed.document + '.zip',
      path: parsed.document + '.zip',
      documentId: parsed.documentId,
      coverBoard: parsed.coverBoard
    });
  }
  return { items };
}
export function installImports(app, s, c, access) {
  installBoardIdentity(app, s, access);
  installBoardRemovals(app, s, access);
  s.run(
    'CREATE TABLE IF NOT EXISTS source_previews(version INTEGER PRIMARY KEY REFERENCES versions,hash TEXT NOT NULL)'
  );
  s.transaction(() => {
    const columns = s.all('PRAGMA table_info(initial_imports)');
    const legacy = columns.some((column) => column.name === 'pid' && column.pk);
    if (legacy) s.run('ALTER TABLE initial_imports RENAME TO legacy_initial_imports');
    s.run(`CREATE TABLE IF NOT EXISTS initial_imports(pid INTEGER,digest TEXT,
      doc INTEGER PRIMARY KEY REFERENCES documents,release INTEGER REFERENCES releases)`);
    if (legacy) {
      s.run(
        'INSERT INTO initial_imports SELECT pid,digest,doc,release FROM legacy_initial_imports'
      );
      s.run('DROP TABLE legacy_initial_imports');
    }
    s.run('CREATE INDEX IF NOT EXISTS initial_import_digest ON initial_imports(pid,digest)');
  });
  const canUpload = (req, res, next) => {
    access(req, req.params.pid, 'upload');
    next();
  };
  const execute = createImporter(s, c, access);
  installSourceReuse(app, s, c, canUpload);
  app.post('/api/projects/:pid/import', canUpload, uploadDelivery, async (req, res) => {
    res.json(await execute(req));
  });
}

export function createImporter(s, c, access) {
  const cache = standaloneCache(s, digest);
  return async function execute(req, progress = () => {}) {
    access(req, req.params.pid, 'upload');
    const { pid } = req.params,
      archive = req.files.archive?.[0],
      source = req.files.source?.[0],
      draftNote = req.body.note ? text(req.body.note, '版本说明', 1000) : undefined;
    const raster = req.body.format === 'image';
    const editing = req.body.editDraft === '1';
    const plugin = req.body.format === 'plugin';
    const identity = plugin && readBoardIdentity(req.body);
    const existing = req.body.doc ? c.document(req, req.body.doc, 'upload').doc : null;
    if (existing && existing.pid !== Number(pid)) reject(404, '目标文件不在当前项目');
    function currentBase() {
      const docAccess = existing && c.document(req, existing.id, 'upload');
      const prior = existing
        ? c.editingBase(existing.id, req.body.base, req.body.head, req.body.revision)
        : null;
      if (existing && !editing) c.requireNoDraft(existing.id);
      if (editing) {
        if (!prior || prior.confirmed) reject(409, '请选择未发布的草稿');
        if (prior.author !== req.user.id && docAccess.role !== 'owner')
          reject(403, '只有草稿作者或管理员可以编辑');
        if (
          s.one('SELECT id FROM releases WHERE doc=? AND parentNumber=?', existing.id, prior.number)
        )
          reject(409, '此草稿已有后续版本，无法原位编辑');
      }
      return prior;
    }
    if (editing && !archive && !source) {
      const result = s.transaction(() => {
        const prior = currentBase();
        if (draftNote !== undefined && prior.note !== draftNote)
          s.run('UPDATE releases SET note=?,revision=revision+1 WHERE id=?', draftNote, prior.id);
        return { id: prior.id, doc: prior.doc, number: prior.number };
      });
      return result;
    }
    if (raster && !source) reject(400, '请选择独立设计稿或图片');
    if (!raster && !archive) reject(400, '请选择 PS 导出 ZIP 或文件夹');
    const base = currentBase();
    if (plugin && req.body.pluginDelta === true) {
      archive.buffer = await restorePluginZip(
        s,
        archive.buffer,
        pluginImageHashes(c, req, req.body)
      );
      archive.size = archive.buffer.length;
    }
    if (req.body.reuseRelease) {
      if (!raster || !source) reject(400, '请选择独立源稿');
      restoreUpload(s, c, req, source);
    }
    if (source?.buffer) source.originalname = sourceName(source);
    const previousSource =
      base && !source ? JSON.parse(base.items).find((i) => i.kind === 'source') : null;
    let parsed,
      reusedParse = false;
    const photoshop = raster && /\.ps[db]$/i.test(source.originalname);
    if (raster) {
      if (photoshop) {
        source.hash ??= digest(source.buffer);
        parsed = cache.get(pid, source.hash, source.originalname);
        reusedParse = !!parsed;
      }
      if (!parsed) {
        source.buffer ??= s.sources.read(source.hash, true);
        parsed = await runWorker(
          new URL('./standalone-worker.js', import.meta.url),
          {
            source: source.buffer,
            name: source.originalname
          },
          progress
        );
      }
      if (
        base &&
        parsed.artboards.every((b) => b.id === 'image') &&
        !JSON.parse(base.items).some(
          (i) =>
            (i.kind === 'board' && i.key === 'image') || (i.kind === 'slice' && i.board === 'image')
        )
      )
        reject(400, '此文档含 Photoshop 画板，请上传含画板的 PSD 或交付包');
    } else {
      const worker = new URL('./delivery-worker.js', import.meta.url);
      parsed = await runWorker(
        worker,
        {
          archive: archive.buffer,
          source: source?.buffer,
          deferSource: !!previousSource
        },
        progress
      );
      if (parsed.needsSource)
        parsed = await runWorker(
          worker,
          {
            archive: archive.buffer,
            source: s.sources.read(c.hash(previousSource))
          },
          progress
        );
      // Only validated native manifests have a documentId. The worker checks their scope.
      if (plugin && !parsed.documentId) reject(400, '直接投递需要 Photoshop 插件导出的交付包');
      if (
        identity &&
        (parsed.documentId !== identity.sourceId ||
          parsed.artboards.length !== 1 ||
          parsed.artboards[0].id !== identity.layerKey ||
          parsed.artboards[0].name.trim() !== req.body.documentName)
      )
        reject(409, '上传的画板与所选 PSD、图层或名称不一致，请重新发送');
      if (identity && parsed.scope === 'full') parsed.scope = 'selected';
      if (parsed.documentId) parsed.zip = archive.buffer;
    }
    access(req, pid, 'upload');
    currentBase();
    if (!raster) {
      const review = checkImportScope(req, parsed, base, archive.buffer, source);
      if (review) return { review };
    } else if (req.body.intent || req.body.scope || req.body.reviewToken)
      reject(400, '独立设计文件无需选择画板范围');
    if (base && parsed.documentId) {
      const previousItems = JSON.parse(base.items);
      await fillLegacyBoardFrames(s, previousItems);
      const oldSlices = new Map(
        previousItems.filter((i) => i.kind === 'slice').map((i) => [i.key, i])
      );
      for (const board of parsed.artboards)
        for (const slice of board.slices) {
          const old = oldSlices.get(String(slice.layerId));
          slice.sourceBounds = { x: slice.x, y: slice.y, width: slice.width, height: slice.height };
          if (!old?.center || (old.mode && old.mode !== pluginSliceMode(slice))) continue;
          if (old.webCanvas || (old.webCanvas === undefined && !old.sourceBounds && old.center)) {
            const png = await canvasPng(slice.bytes, slice, old.width, old.height);
            slice.x -= Math.trunc((old.width - slice.width) / 2);
            slice.y -= Math.trunc((old.height - slice.height) / 2);
            Object.assign(slice, { width: old.width, height: old.height, webCanvas: true });
            if (png) slice.bytes = png;
          }
          if (
            old.customCenter ||
            old.webCanvas ||
            (!old.sourceBounds && old.webCanvas === undefined)
          ) {
            slice.center = old.center;
            slice.customCenter = true;
          }
        }
    }
    progress(95);
    const documentName =
      plugin && req.body.documentName
        ? text(req.body.documentName, '设计文件名称')
        : parsed.document;
    const fingerprint = existing
      ? null
      : parsed.zip
        ? digest(JSON.stringify([digest(archive.buffer), source ? digest(source.buffer) : null]))
        : deliveryDigest(parsed, source ? (source.hash ?? digest(source.buffer)) : null, digest);
    function commit() {
      const role = access(req, pid, 'upload');
      if (plugin)
        checkPluginDestination(
          s,
          pid,
          { ...req.body, documentName },
          req.user.id,
          existing && c.document(req, existing.id, 'upload').doc
        );
      const target = identity && checkBoardTarget(s, pid, req.body, req.user.id, existing);
      if (target) {
        if (parsed.coverBoard === parsed.artboards[0].id) parsed.coverBoard = target.boardKey;
        parsed.artboards[0].id = target.boardKey;
        parsed.linkedLegacy = !target.archiveSource;
      }
      // A different request may have removed the release owning the cached blobs.
      if (reusedParse && !cache.exists(pid, source.hash, source.originalname))
        reject(409, '复用的解析版本已变化，请重新提交');
      let targetGroup;
      if (!existing) {
        targetGroup = importGroup(s, pid, req.body, req.user.id, role);
        const match =
          !plugin &&
          s.one(
            `SELECT i.doc,i.release FROM initial_imports i JOIN documents d ON d.id=i.doc
           WHERE i.pid=? AND i.digest=? AND d.groupId IS ? AND d.creatorId=? AND d.name=?
           ORDER BY i.doc LIMIT 1`,
            pid,
            fingerprint,
            targetGroup,
            req.user.id,
            documentName
          );
        if (match) return { doc: match.doc, id: match.release, duplicate: true };
      }
      const doc = existing?.id ?? createDocument(s, pid, documentName, targetGroup, req.user.id);
      const prior = currentBase();
      const renamed = prior && target && target.sourceName !== parsed.artboards[0].name;
      const updatingDraft = editing && !renamed;
      if (updatingDraft) checkDraftAnnotations(s, prior.id, parsed);
      const historical = prior && req.body.head !== undefined && Number(req.body.head) !== prior.id;
      const writes = new Map();
      const note = draftNote ?? (renamed ? '' : editing ? prior.note : '');
      const { items, unchanged } = importedItems(
        s,
        c,
        doc,
        parsed,
        source,
        prior,
        req.user.id,
        note,
        historical || editing || !!identity,
        writes,
        photoshop,
        identity && !renamed
      );
      if (identity) {
        s.run(
          `INSERT INTO photoshop_board_links(doc,boardKey,sourceId,layerKey) VALUES(?,?,?,?)
          ON CONFLICT(doc,boardKey) DO NOTHING`,
          doc,
          parsed.artboards[0].id,
          identity.sourceId,
          identity.layerKey
        );
        if (unchanged) return { id: prior.id, doc, number: prior.number, duplicate: true };
      }
      const result = updatingDraft
        ? saveDraft(s, prior, note, items)
        : c.draft(
            doc,
            prior,
            items,
            req.user.id,
            note,
            historical ? prior.number : null,
            plugin && !!prior?.confirmed
          );
      if (renamed) {
        s.run(
          'INSERT INTO photoshop_board_renames VALUES(?,?,?,?)',
          result.id,
          target.boardKey,
          target.sourceName,
          documentName
        );
        s.run(
          'UPDATE canvas_board_metadata SET name=NULL WHERE doc=? AND boardKey=?',
          doc,
          target.boardKey
        );
        if (
          target.fileName === target.sourceName &&
          items.filter((i) => i.kind === 'board').length === 1
        )
          s.run('UPDATE documents SET name=? WHERE id=?', documentName, doc);
      }
      if (!result.duplicate) recordStorageWrites(s, result.id, writes, updatingDraft);
      if (!existing)
        s.run('INSERT INTO initial_imports VALUES(?,?,?,?)', pid, fingerprint, doc, result.id);
      if (
        photoshop &&
        !(reusedParse && result.duplicate && cache.exists(pid, source.hash, source.originalname))
      )
        cache.save(result.id, source.hash, parsed, items, c);
      return result;
    }
    const result = s.transaction(() => {
      const result = commit();
      // Remember the submitted boards even when Photoshop reused all image bytes.
      s.run(
        `INSERT INTO board_upload_activity(uid,asset,uploadedAt)
        SELECT ?,a.id,? FROM releases r,json_each(r.items) i JOIN assets a ON a.id=i.value->>'id'
        WHERE r.id=? AND i.value->>'kind'='board' AND coalesce(i.value->>'key',a.key) IN (SELECT value FROM json_each(?))
        ON CONFLICT(uid,asset) DO UPDATE SET uploadedAt=excluded.uploadedAt`,
        req.user.id,
        new Date().toISOString(),
        result.id,
        JSON.stringify(parsed.artboards.map((b) => b.id))
      );
      if (req.jobId)
        s.run(
          "UPDATE import_jobs SET phase='done',result=?,updated=? WHERE id=?",
          JSON.stringify({ ...result, ...(photoshop && { reusedParse }) }),
          Date.now(),
          req.jobId
        );
      return result;
    });
    if (source || (editing && !result.duplicate)) collect(s);
    return { ...result, warnings: parsed.warnings, ...(photoshop && { reusedParse }) };
  };
}
