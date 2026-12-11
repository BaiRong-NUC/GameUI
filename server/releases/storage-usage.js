import fs from 'node:fs';

// Charge shared content to its earliest visible snapshot for the document total.
// A blob file and a SQLite chunk are separate physical copies even for the same hash.
function contentUnits(s, where, id) {
  return s.all(
    `WITH items AS (
       SELECT r.id AS release,i.value AS item FROM releases r,json_each(r.items) i WHERE ${where}
     ), versions_used AS (
       SELECT item->>'version' AS version,min(release) AS release FROM items GROUP BY version
     ), sources AS (
       SELECT v.hash,min(u.release) AS release FROM versions_used u JOIN versions v ON v.id=u.version
       JOIN assets a ON a.id=v.asset AND a.kind='source' JOIN source_manifests m ON m.hash=v.hash GROUP BY v.hash
     ), blobs AS (
       SELECT v.hash,u.release FROM versions_used u JOIN versions v ON v.id=u.version
       JOIN assets a ON a.id=v.asset WHERE a.kind<>'source' OR v.hash NOT IN (SELECT hash FROM sources)
       UNION ALL SELECT p.hash,u.release FROM versions_used u JOIN source_previews p ON p.version=u.version
       UNION ALL SELECT f.value->>'hash',i.release FROM items i,json_each(i.item,'$.packs') p
         JOIN board_packs b ON b.id=p.value->>'id',json_each(b.files) f
     ), chunks AS (
       SELECT p.chunk,min(s.release) AS release FROM sources s JOIN source_parts p ON p.source=s.hash GROUP BY p.chunk
     ) SELECT 'blob:' || hash AS key, min(release) AS release, NULL AS bytes FROM blobs GROUP BY hash
       UNION ALL SELECT 'chunk:' || k.chunk,k.release,length(c.bytes) FROM chunks k JOIN source_chunks c ON c.hash=k.chunk`,
    id
  );
}

export function recordStorageWrites(s, release, writes, editing) {
  if (editing) {
    const previous = s.one('SELECT draftWrites FROM release_storage WHERE release=?', release);
    if (!previous) return; // Pre-upgrade draft: the original writes are unknown.
    const retained = new Set(contentUnits(s, 'r.id=?', release).map((unit) => unit.key));
    for (const [key, bytes] of JSON.parse(previous.draftWrites))
      if (retained.has(key)) writes.set(key, bytes);
  }
  const bytes = [...writes.values()].reduce((sum, size) => sum + size, 0);
  s.run(
    'INSERT OR REPLACE INTO release_storage VALUES(?,?,?)',
    release,
    bytes,
    JSON.stringify([...writes])
  );
}

export function documentStorage(s, doc, drafts) {
  const where = drafts ? 'r.doc=?' : 'r.doc=? AND r.confirmed IS NOT NULL';
  const releases = {};
  for (const row of s.all(
    `SELECT r.id,st.addedBytes FROM releases r LEFT JOIN release_storage st ON st.release=r.id WHERE ${where}`,
    doc
  ))
    releases[row.id] = { bytes: row.addedBytes ?? 0, reconstructed: row.addedBytes == null };
  let total = 0;
  for (const unit of contentUnits(s, where, doc)) {
    const bytes = unit.bytes ?? fs.statSync(s.blob(unit.key.slice(5))).size;
    total += bytes;
    if (releases[unit.release].reconstructed) releases[unit.release].bytes += bytes;
  }
  return { total, releases };
}

export function projectStats(s, pid, drafts) {
  const where = `r.doc IN (SELECT id FROM documents WHERE pid=?)${drafts ? '' : ' AND r.confirmed IS NOT NULL'}`;
  // A version with several boards counts once. The left join also keeps boardless deliveries.
  const counts = s.one(
    `WITH visible AS (
       SELECT r.doc,d.name,r.confirmed,min(coalesce(m.hidden,0)) AS allBoardsHidden
       FROM releases r JOIN documents d ON d.id=r.doc
       LEFT JOIN json_each(r.items) b ON b.value->>'kind'='board'
       LEFT JOIN assets a ON a.id=b.value->>'id'
       LEFT JOIN canvas_board_metadata m ON m.doc=r.doc AND m.boardKey=coalesce(b.value->>'key',a.key)
       WHERE ${where} GROUP BY r.id
     ) SELECT count(*) FILTER (WHERE allBoardsHidden=0) AS branches,
       count(confirmed) FILTER (WHERE allBoardsHidden=0) AS releases,
       count(DISTINCT doc) FILTER (WHERE lower(name) LIKE '%.psd' OR lower(name) LIKE '%.psb') AS psds
     FROM visible`,
    pid
  );
  let bytes = 0;
  for (const unit of contentUnits(s, where, pid))
    bytes += unit.bytes ?? fs.statSync(s.blob(unit.key.slice(5))).size;
  return { ...counts, bytes };
}

// A content unit may be referenced by many versions in several projects.
export function storageOverview(s, directory) {
  const projects = s.all('SELECT id,name FROM projects ORDER BY id');
  const units = new Map();
  for (const project of projects) {
    project.bytes = 0;
    for (const unit of contentUnits(
      s,
      'r.doc IN (SELECT id FROM documents WHERE pid=?)',
      project.id
    )) {
      let shared = units.get(unit.key);
      if (!shared) {
        shared = {
          bytes:
            unit.bytes ??
            fs.statSync(s.blob(unit.key.slice(5)), { throwIfNoEntry: false })?.size ??
            0,
          projects: []
        };
        units.set(unit.key, shared);
      }
      shared.projects.push(project);
    }
  }
  for (const unit of units.values()) {
    const share = Math.floor(unit.bytes / unit.projects.length);
    const remainder = unit.bytes % unit.projects.length;
    unit.projects.forEach((project, index) => {
      project.bytes += share + Number(index < remainder);
    });
  }
  const disk = fs.statfsSync(directory);
  const total = disk.blocks * disk.bsize;
  const free = disk.bavail * disk.bsize;
  const projectBytes = projects.reduce((sum, p) => sum + p.bytes, 0);
  return { total, free, projectBytes, other: Math.max(0, total - free - projectBytes), projects };
}
