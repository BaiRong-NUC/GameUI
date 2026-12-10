export function ensureAsset(s, doc, kind, key) {
  const existing = s.one('SELECT id FROM assets WHERE doc=? AND kind=? AND key=?', doc, kind, key);
  if (existing) return existing.id;
  return s.insert(
    'INSERT INTO assets(id,doc,kind,key) VALUES(?,?,?,?)',
    s.nextNumber('assets', s.one('SELECT max(id) AS n FROM assets').n),
    doc,
    kind,
    key
  );
}

export function assetVersions(s) {
  function version(doc, kind, key, hash, user, note, metadataChanged = false) {
    const asset = ensureAsset(s, doc, kind, key);
    const old = s.one('SELECT * FROM versions WHERE asset=? ORDER BY number DESC LIMIT 1', asset);
    if (old?.hash === hash && !metadataChanged)
      return { id: asset, version: old.id, number: old.number };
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
  function hash(item) {
    const v = s.one('SELECT hash FROM versions WHERE id=? AND asset=?', item.version, item.id);
    return v.hash;
  }
  return { version, hash, file: (item) => s.blob(hash(item)) };
}
