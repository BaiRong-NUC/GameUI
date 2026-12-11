import { reject, text } from '../infra/storage.js';
import { checkPluginDestination } from '../documents/groups.js';

// An old native delivery already contains both identifiers in its archive and board items.
// Explicit links also cover legacy records whose original export omitted the document ID.
export function sourceBoards(s, pid, groupId, uid) {
  const boards = s.all(
    `WITH heads AS (
    SELECT d.id AS doc,d.name AS fileName,d.creatorId,r.id AS head,r.number,r.revision,r.items,
      (SELECT j.value FROM json_each(r.items) j WHERE j.value->>'kind'='archive' LIMIT 1) AS archive
    FROM documents d LEFT JOIN releases r ON r.id=(SELECT id FROM releases WHERE doc=d.id ORDER BY number DESC LIMIT 1)
    WHERE d.pid=? AND d.groupId IS ? AND (d.groupId IS NOT NULL OR d.creatorId=?)
  ), previews AS MATERIALIZED (
    SELECT h.doc,coalesce(b.value->>'key',a.key) AS boardKey,b.value->>'name' AS sourceName,a.id AS asset,
      b.value->>'version' AS version,1 AS hasPreview,b.value->>'sourceUnverified' AS unverified
      FROM heads h,json_each(h.items) b JOIN assets a ON a.id=b.value->>'id' WHERE b.value->>'kind'='board'
  ), parts AS (
    SELECT * FROM previews
    UNION ALL
    SELECT h.doc,b.value->>'board',coalesce(b.value->>'boardName',h.fileName),min(b.value->>'id'),NULL,0,b.value->>'sourceUnverified'
      FROM heads h,json_each(h.items) b WHERE b.value->>'kind'='slice' AND NOT EXISTS (
      SELECT 1 FROM previews p WHERE p.doc=h.doc AND p.boardKey=b.value->>'board')
      GROUP BY h.doc,b.value->>'board'
    UNION ALL
    SELECT h.doc,a.key,h.fileName,a.id,NULL,0,NULL FROM heads h JOIN assets a ON a.doc=h.doc AND a.kind='board' WHERE h.head IS NULL
  ) SELECT h.doc,h.fileName,h.creatorId,h.head,h.number,h.revision,b.asset,b.boardKey,
    b.version,b.hasPreview,b.sourceName,coalesce(m.name,b.sourceName) AS name,
    coalesce(l.sourceId,CASE WHEN b.unverified IS NOT 1 THEN h.archive->>'documentId' END) AS sourceId,
    h.archive->>'documentId' AS archiveSource,coalesce(l.layerKey,b.boardKey) AS layerKey,
    l.sourceId IS NOT NULL AS bound,coalesce(m.hidden,0) AS hidden
    FROM heads h JOIN parts b ON b.doc=h.doc
    LEFT JOIN photoshop_board_links l ON l.doc=h.doc AND l.boardKey=b.boardKey
    LEFT JOIN canvas_board_metadata m ON m.doc=h.doc AND m.boardKey=b.boardKey
    ORDER BY h.doc,b.asset`,
    Number(pid),
    groupId,
    uid
  );
  // A later website import can replace the archive. Recover the ID from older native
  // snapshots only when every identified delivery of that board agrees on its origin.
  const unknown = boards.filter((b) => !b.sourceId && !b.archiveSource);
  if (unknown.length) {
    const history = s.all(
      `WITH archives AS MATERIALIZED (
      SELECT r.doc,r.items,a.value->>'documentId' AS sourceId FROM releases r,json_each(r.items) a
      WHERE r.doc IN (SELECT value FROM json_each(?)) AND a.value->>'kind'='archive' AND a.value->>'documentId' IS NOT NULL
    ) SELECT h.doc,CASE WHEN i.value->>'kind'='board' THEN i.value->>'key' ELSE i.value->>'board' END AS layerKey,
      json_group_array(DISTINCT h.sourceId) AS sources FROM archives h,json_each(h.items) i
      WHERE i.value->>'kind' IN ('board','slice') AND i.value->>'sourceUnverified' IS NOT 1 GROUP BY h.doc,layerKey`,
      JSON.stringify([...new Set(unknown.map((b) => b.doc))])
    );
    const sources = new Map(
      history.map((h) => [JSON.stringify([h.doc, h.layerKey]), JSON.parse(h.sources)])
    );
    for (const b of unknown) {
      const ids = sources.get(JSON.stringify([b.doc, b.boardKey]));
      if (ids?.length === 1) b.sourceId = ids[0];
      else if (ids?.length) b.possibleSources = ids;
    }
  }
  return boards;
}

export function boardCandidates(rows, sourceId, layerKey, name) {
  const exact = rows.filter((b) => b.sourceId === sourceId && b.layerKey === layerKey);
  const bound = exact.filter((b) => b.bound);
  if (exact.length) return { exact: true, choices: bound.length ? bound : exact };
  return {
    exact: false,
    choices: rows.filter(
      (b) =>
        !b.sourceId &&
        (!b.possibleSources || b.possibleSources.includes(sourceId)) &&
        (!b.archiveSource || b.archiveSource === sourceId) &&
        (b.layerKey === layerKey || b.name.toLowerCase() === name.toLowerCase())
    )
  };
}

export function readBoardIdentity(body) {
  if (body.sourceId === undefined && body.layerKey === undefined) return null;
  const sourceId = text(body.sourceId, 'PSD 文档标识', 256);
  if (typeof body.layerKey !== 'string' || !/^(?:\d{1,20}|image)$/.test(body.layerKey))
    reject(400, 'PS 画板图层 ID 无效');
  return { sourceId, layerKey: body.layerKey };
}

export function checkBoardTarget(s, pid, options, uid, existing) {
  const identity = readBoardIdentity(options);
  if (!identity) return;
  if (options.head !== undefined && Number(options.head) !== Number(options.base))
    reject(409, 'PS 画板上传需要使用最新版本');
  const records = sourceBoards(s, pid, Number(options.groupId) || null, uid);
  const { exact, choices } = boardCandidates(
    records,
    identity.sourceId,
    identity.layerKey,
    options.documentName
  );
  const choice = choices.find(
    (entry) => entry.doc === existing?.id && entry.asset === Number(options.targetBoard)
  );
  if (!choice && (existing || exact || (choices.length && options.newBoard !== true)))
    reject(409, '画板关联已变化，请重新选择上传目标');
  return choice;
}

export function installBoardIdentity(app, s, access) {
  app.post('/api/projects/:pid/photoshop/targets', (req, res) => {
    const pid = req.params.pid;
    access(req, pid, 'upload');
    const { groupId, boards } = req.body;
    checkPluginDestination(s, pid, { groupId }, req.user.id);
    const sourceId = text(req.body.sourceId, 'PSD 文档标识', 256);
    if (!Array.isArray(boards)) reject(400, '请选择要上传的画板');
    const rows = sourceBoards(s, pid, Number(groupId) || null, req.user.id);
    res.json(
      boards.map(({ layerKey, name }) => {
        readBoardIdentity({ sourceId, layerKey });
        return { layerKey, ...boardCandidates(rows, sourceId, layerKey, text(name, '画板名称')) };
      })
    );
  });
}
