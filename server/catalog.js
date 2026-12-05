import { reject } from './storage.js';
import { capabilities } from './auth.js';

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
  const select = `SELECT r.*,u.name AS authorName,c.name AS confirmerName FROM releases r JOIN users u ON u.id=r.author LEFT JOIN users c ON c.id=r.confirmer `;
  const latest = (doc) => s.one(select + 'WHERE r.doc=? ORDER BY r.number DESC LIMIT 1', doc);
  function document(req, id, action) {
    const doc = s.one('SELECT * FROM documents WHERE id=?', id);
    if (!doc) reject(404, '设计文件不存在');
    const role = access(req, doc.pid, action);
    return { doc, role };
  }
  function release(req, id, action = 'preview') {
    const row = s.one(select + 'WHERE r.id=?', id);
    if (!row) reject(404, '交付版本不存在');
    const { role } = document(req, row.doc, action);
    if (!row.confirmed && !capabilities[role].includes('upload')) reject(403, '此交付仍为草稿');
    return { ...row, items: JSON.parse(row.items) };
  }
  function describe(row) {
    const { items, ...rest } = row;
    return rest;
  }
  function version(doc, kind, key, hash, user, note) {
    s.run('INSERT OR IGNORE INTO assets(doc,kind,key) VALUES(?,?,?)', doc, kind, key);
    const asset = s.one(
      'SELECT id FROM assets WHERE doc=? AND kind=? AND key=?',
      doc,
      kind,
      key
    ).id;
    const old = s.one('SELECT * FROM versions WHERE asset=? ORDER BY number DESC LIMIT 1', asset);
    if (old?.hash === hash) return { id: asset, version: old.id, number: old.number };
    const number = s.nextNumber(`asset:${asset}`, old?.number),
      version = s.insert(
        'INSERT INTO versions(id,asset,number,hash,author,created,note) VALUES(?,?,?,?,?,?,?)',
        s.nextNumber('versions', s.one('SELECT max(id) AS n FROM versions').n),
        asset,
        number,
        hash,
        user,
        new Date().toISOString(),
        note
      );
    return { id: asset, version, number };
  }
  function checkBase(doc, base) {
    const prior = latest(doc);
    if (Number(base) !== (prior?.id || 0)) reject(409, '设计文件已有新草稿，请刷新后重新提交');
    return prior;
  }
  function draft(doc, prior, items, user, note) {
    items.sort((a, b) => a.id - b.id);
    const summary = differences(prior ? JSON.parse(prior.items) : [], items);
    if (prior && !Object.values(summary).some((list) => list.length))
      return { id: prior.id, doc, number: prior.number, duplicate: true, summary };
    const number = s.nextNumber(`doc:${doc}`, prior?.number);
    const id = s.insert(
      'INSERT INTO releases(id,doc,number,author,created,note,items) VALUES(?,?,?,?,?,?,?)',
      s.nextNumber('releases', s.one('SELECT max(id) AS n FROM releases').n),
      doc,
      number,
      user,
      new Date().toISOString(),
      note,
      JSON.stringify(items)
    );
    return { id, doc, number, summary };
  }
  function file(item) {
    const v = s.one('SELECT hash FROM versions WHERE id=? AND asset=?', item.version, item.id);
    return s.blob(v.hash);
  }
  return { select, latest, describe, document, release, version, checkBase, draft, file };
}
