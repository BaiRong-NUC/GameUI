import { assetVersions } from '../assets/versions.js';
import { canManageDesign, documentAccess } from '../documents/documents.js';
import { reject } from '../infra/storage.js';
import { capabilities } from '../identity/auth.js';
import { canDownloadSlices } from '../../public/shared/delivery-slices.js';

export function itemFor(row, id) {
  const item = row.items.find((i) => i.id === Number(id));
  if (!item) reject(404, '当前交付中没有此素材');
  return item;
}

export function checkRevision(row, expected = 0) {
  if (Number(expected) !== (row?.revision ?? 0)) reject(409, '草稿内容已变化，请刷新后重新核对');
}

export function differences(before, after) {
  const previous = new Map(before.map((item) => [item.id, item])),
    current = new Set(after.map((item) => item.id));
  const added = [],
    changed = [],
    removed = before.filter((item) => !current.has(item.id));
  for (const item of after) {
    const old = previous.get(item.id);
    if (!old) added.push(item);
    else if (JSON.stringify(old) !== JSON.stringify(item)) changed.push(item);
  }
  const label = (item) => ({
    id: item.id,
    kind: item.kind,
    name: item.name,
    path: item.path,
    number: item.number
  });
  return { added: added.map(label), changed: changed.map(label), removed: removed.map(label) };
}
export function catalog(s, access) {
  const superseded = `EXISTS(SELECT 1 FROM releases child JOIN photoshop_board_renames rename ON rename.release=child.id
    WHERE child.doc=r.doc AND child.parentNumber=r.number)`;
  const select = `SELECT r.*,u.name AS authorName,c.name AS confirmerName,u.removed AS authorRemoved,c.removed AS confirmerRemoved,
    ${superseded} AS supersededDraft,'画板改名：' || n.beforeName || ' → ' || n.afterName AS boardRename FROM releases r
    LEFT JOIN photoshop_board_renames n ON n.release=r.id JOIN users u ON u.id=r.author LEFT JOIN users c ON c.id=r.confirmer `;
  const latest = (doc) => s.one(select + 'WHERE r.doc=? ORDER BY r.number DESC LIMIT 1', doc);
  const document = documentAccess(s, access);
  const { version, hash, file } = assetVersions(s);
  function releaseAccess(req, row, action) {
    const result = document(req, row.doc, action);
    if (action === 'slice' && !canDownloadSlices(capabilities[result.role], row))
      reject(403, '研发只能下载已发布版本的切图、切图包和 Unity 布局');
    return result;
  }
  function readRelease(req, id, action = 'preview') {
    const row = s.one(select + 'WHERE r.id=?', id);
    if (!row) reject(404, '交付版本不存在');
    const { doc, role } = releaseAccess(req, row, action);
    return { row: { ...row, items: JSON.parse(row.items) }, doc, role };
  }
  function managedRelease(req, id, verb) {
    const result = readRelease(req, id);
    if (!canManageDesign(result.role, req.user.id, result.row.author))
      reject(403, `只有管理员、项目管理员或提交此版本的美术可以${verb}此版本`);
    return result;
  }
  function describe(row) {
    const { items, ...rest } = row;
    return rest;
  }
  function checkBase(doc, base) {
    const prior = latest(doc);
    if (Number(base) !== (prior?.id || 0)) reject(409, '设计文件已有新草稿，请刷新后重新提交');
    return prior;
  }
  const pendingDraft = (doc) =>
    s.one(
      `SELECT r.id,r.number FROM releases r WHERE r.doc=? AND r.confirmed IS NULL AND NOT ${superseded} ORDER BY r.number DESC LIMIT 1`,
      doc
    );
  function requireNoDraft(doc) {
    const pending = pendingDraft(doc);
    if (pending) reject(409, `V${pending.number} 草稿待确认，请先确认交付或删除草稿`);
  }
  function editingBase(doc, base, expectedHead = base, revision) {
    const head = checkBase(doc, expectedHead);
    if (Number(base) === Number(expectedHead)) {
      checkRevision(head, revision);
      return head;
    }
    const source = s.one('SELECT * FROM releases WHERE id=? AND doc=?', Number(base), doc);
    if (!source) reject(409, '所选底本不存在，请重新选择交付版本');
    checkRevision(source, revision);
    return source;
  }
  function draft(doc, prior, items, user, note, sourceNumber = null, forceNewVersion = false) {
    items.sort((a, b) => a.id - b.id);
    const summary = differences(prior ? JSON.parse(prior.items) : [], items);
    if (
      !forceNewVersion &&
      prior &&
      sourceNumber === null &&
      !Object.values(summary).some((list) => list.length)
    )
      return { id: prior.id, doc, number: prior.number, duplicate: true, summary };
    const number = s.one(
      'SELECT coalesce(max(number),0)+1 AS next FROM releases WHERE doc=?',
      doc
    ).next;
    const id = s.insert(
      'INSERT INTO releases(id,doc,number,author,created,note,items,sourceNumber,parentNumber) VALUES(?,?,?,?,?,?,?,?,?)',
      s.nextNumber('releases', s.one('SELECT max(id) AS n FROM releases').n),
      doc,
      number,
      user,
      new Date().toISOString(),
      note,
      JSON.stringify(items),
      sourceNumber,
      sourceNumber ?? prior?.number ?? 0
    );
    return { id, doc, number, summary };
  }
  return {
    select,
    latest,
    describe,
    document,
    releaseAccess,
    readRelease,
    release: (req, id, action) => readRelease(req, id, action).row,
    managedRelease,
    version,
    hash,
    checkBase,
    pendingDraft,
    requireNoDraft,
    editingBase,
    draft,
    file
  };
}
