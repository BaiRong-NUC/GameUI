import { createHmac, randomBytes } from 'node:crypto';
import { digest, reject } from '../infra/storage.js';

const key = randomBytes(32);
const scopes = ['selected', 'full'];

// A selected export owns every slice on its included boards, including removals.
export function outsideBoards(item, boardIds) {
  return !boardIds.has(item.kind === 'board' ? item.key : item.board);
}

export function outsideBoardMove(prior, artboards, boardIds) {
  const retained = new Map(
    prior.filter((i) => i.kind === 'slice' && outsideBoards(i, boardIds)).map((i) => [i.key, i])
  );
  for (const target of artboards) {
    for (const slice of target.slices) {
      const old = retained.get(String(slice.layerId));
      if (!old) continue;
      const source = prior.find((i) => i.kind === 'board' && i.key === old.board);
      return `切图 #${old.key} 从包外画板「${source?.name ?? old.board}」(#${old.board}) 移至画板「${target.name}」(#${target.id})，请将这两个画板一起导出后再局部更新。`;
    }
  }
}

export function checkImportScope(req, parsed, base, archive, source) {
  const { intent, scope, reviewToken } = req.body;
  if (intent !== undefined && intent !== 'review') reject(400, '无效的导入请求');
  if (
    scope !== undefined &&
    !(scopes.includes(scope) || (scope === 'layers' && parsed.scope === 'layers'))
  )
    reject(400, '请选择有效的更新范围');
  if (parsed.scope && scope && parsed.scope !== scope) reject(400, '所选范围与清单声明冲突');
  if (!base) {
    if (intent || scope || reviewToken) reject(400, '首次建档无需核对已有画板');
    // Preserve fingerprints used by existing first-import records.
    parsed.scope ??= 'full';
    return;
  }
  if (!intent && parsed.scope && !reviewToken) return;

  if (!intent && (!scope || !reviewToken))
    reject(428, '此交付包未声明范围，请先核对预计移除项，再选择更新范围并确认保存');
  const identity = [
    req.user.id,
    base.doc,
    base.id,
    base.revision,
    req.body.editDraft,
    req.body.head ?? req.body.base,
    digest(archive),
    source && [source.originalname, digest(source.buffer)]
  ];
  const tokenFor = (choice) =>
    createHmac('sha256', req.reviewKey ?? key)
      .update(JSON.stringify([...identity, choice]))
      .digest('hex');
  if (!intent) {
    if (reviewToken !== tokenFor(scope)) reject(409, '核对信息已失效，请重新检查交付包');
    parsed.scope = scope;
    return;
  }

  const prior = JSON.parse(base.items);
  const boards = new Set(parsed.artboards.map((b) => b.id));
  const slices = new Set(parsed.artboards.flatMap((b) => b.slices.map((s) => String(s.layerId))));
  const absent = prior.filter((i) =>
    i.kind === 'board' ? !boards.has(i.key) : i.kind === 'slice' && !slices.has(i.key)
  );
  const names = new Map(prior.filter((i) => i.kind === 'board').map((i) => [i.key, i.name]));
  const choices = {};
  for (const choice of parsed.scope ? [parsed.scope] : scopes) {
    const error = choice !== 'full' ? outsideBoardMove(prior, parsed.artboards, boards) : undefined;
    if (error && (parsed.scope || scope) === choice) reject(409, error);
    const removed = absent.filter(
      (i) => choice === 'full' || (choice === 'selected' && !outsideBoards(i, boards))
    );
    choices[choice] = {
      error,
      removed: removed.map((i) => ({
        kind: i.kind,
        key: i.key,
        name: i.name,
        path: i.path,
        board: names.get(i.board)
      })),
      token: tokenFor(choice)
    };
  }
  return { base: base.id, number: base.number, scope: parsed.scope, choices };
}
