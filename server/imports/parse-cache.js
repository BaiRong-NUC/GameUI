// Bump when standalone rendering or layer extraction changes. Cached blob hashes are
// kept alive by the release whose items were built from this exact parse.
const renderer = 7;

export function deliveryDigest(parsed, sourceHash, digest) {
  const boards = parsed.artboards.map(({ preview, slices, ...fields }) => ({
    ...fields,
    preview: typeof preview === 'string' ? preview : digest(preview),
    slices: slices.map(({ bytes, ...slice }) => slice)
  }));
  return digest(JSON.stringify([parsed.document, parsed.scope, boards, sourceHash]));
}

// Before the cache existed, initial_imports already recorded a fingerprint of the
// standalone parse. A legacy snapshot with hidden layers predates hidden slice rendering.
// For other documents the complete fingerprint must still match.
function legacyParse(s, pid, hash, name, digest) {
  const rows = s.all(
    `SELECT r.id,r.items,i.digest FROM initial_imports i JOIN releases r ON r.id=i.release
    JOIN documents d ON d.id=r.doc WHERE i.pid=? AND d.name=?`,
    pid,
    name
  );
  for (const row of rows) {
    const items = JSON.parse(row.items);
    const versions = new Map(
      s
        .all(
          `SELECT v.id,v.hash FROM versions v JOIN json_each(?) j
      ON v.id=j.value->>'version'`,
          row.items
        )
        .map((v) => [v.id, v.hash])
    );
    const source = items.find((i) => i.kind === 'source');
    if (
      versions.get(source?.version) !== hash ||
      source.name !== name ||
      items.some(
        (i) =>
          i.kind === 'archive' ||
          (i.kind === 'board' && !i.reviewMarkedOnly && i.layers?.length) ||
          i.layers?.some(
            (layer) =>
              layer.hidden ||
              /^-[hs]-/i.test(layer.name) ||
              layer.type === 'shape' ||
              layer.type === 'text' ||
              layer.styleDetails
          )
      )
    )
      continue;
    const preview = s.one('SELECT hash FROM source_previews WHERE version=?', source.version);
    if (!preview) continue;
    const warnings = [],
      artboards = [];
    for (const b of items.filter((i) => i.kind === 'board')) {
      const { x, y, width, height, layers } = b;
      const slices = items
        .filter((i) => i.kind === 'slice' && i.board === b.key)
        .map((i) => ({
          ...(typeof i.marked === 'boolean' && { marked: i.marked }),
          ...(i.mode && { mode: i.mode }),
          layerId: /^\d+$/.test(i.key) ? Number(i.key) : i.key,
          name: i.name,
          path: i.path,
          x: i.x,
          y: i.y,
          width: i.width,
          height: i.height,
          bytes: versions.get(i.version)
        }));
      if (
        b.key !== 'image' &&
        artboards.some(
          (a) => x < a.x + a.width && x + width > a.x && y < a.y + a.height && y + height > a.y
        )
      )
        warnings.push(`画板「${b.name}」与其他画板重叠，交叠区域显示 PSD 中保存的合成画面。`);
      for (const layer of layers) {
        if (!layer.sliceWarning) continue;
        if (!layer.sliceKey)
          warnings.push(
            `切图「${layer.name}」未生成独立 PNG：${layer.sliceWarning}。可在画板预览中查看。`
          );
        else if (!layer.sliceWarning.startsWith('独立 PNG 保留本层外观'))
          warnings.push(`切图「${layer.name}」：${layer.sliceWarning}。`);
      }
      artboards.push({
        id: b.key,
        name: b.name,
        x,
        y,
        width,
        height,
        ...(b.key !== 'image' && { hidden: false }),
        ...(b.reviewMarkedOnly && { reviewMarkedOnly: true }),
        texts: [],
        layers,
        preview: versions.get(b.version),
        slices
      });
    }
    const parsed = {
      document: name,
      scope: 'full',
      artboards,
      sourcePreview: preview.hash,
      warnings
    };
    if (deliveryDigest(parsed, hash, digest) === row.digest)
      return { release: row.id, items: row.items, parsed };
  }
}

export function standaloneCache(s, digest) {
  s.run(`CREATE TABLE IF NOT EXISTS standalone_parses(
    release INTEGER PRIMARY KEY REFERENCES releases ON DELETE CASCADE,
    hash TEXT NOT NULL, name TEXT NOT NULL, renderer INTEGER NOT NULL, parsed TEXT NOT NULL)`);
  s.run('CREATE INDEX IF NOT EXISTS standalone_source ON standalone_parses(hash,name,renderer)');
  s.run(`CREATE TRIGGER IF NOT EXISTS invalidate_standalone_parse AFTER UPDATE OF items ON releases
    WHEN NEW.items <> OLD.items BEGIN DELETE FROM standalone_parses WHERE release=OLD.id; END`);
  return {
    exists(pid, hash, name) {
      return !!s.one(
        `SELECT 1 FROM standalone_parses p JOIN releases r ON r.id=p.release
        JOIN documents d ON d.id=r.doc WHERE d.pid=? AND p.hash=? AND p.name=? AND p.renderer=? LIMIT 1`,
        pid,
        hash,
        name,
        renderer
      );
    },
    get(pid, hash, name) {
      const row = s.one(
        `SELECT p.parsed FROM standalone_parses p JOIN releases r ON r.id=p.release
        JOIN documents d ON d.id=r.doc WHERE d.pid=? AND p.hash=? AND p.name=? AND p.renderer=? LIMIT 1`,
        pid,
        hash,
        name,
        renderer
      );
      if (row) return JSON.parse(row.parsed);
      // Reuse a fingerprint only for the layer types legacyParse can verify.
      // In particular, vector geometry must come from the current PSD reader.
      const legacy = legacyParse(s, pid, hash, name, digest);
      if (legacy) {
        const saved = s.run(
          `INSERT OR REPLACE INTO standalone_parses SELECT id,?,?,?,? FROM releases WHERE id=? AND items=?`,
          hash,
          name,
          renderer,
          JSON.stringify(legacy.parsed),
          legacy.release,
          legacy.items
        );
        if (saved.changes) return legacy.parsed;
      }
    },
    save(release, hash, parsed, items, c) {
      const versions = new Map(items.map((i) => [i.kind + ':' + i.key, i]));
      const preview = s.one(
        'SELECT hash FROM source_previews WHERE version=?',
        versions.get('source:source').version
      );
      const manifest = {
        ...parsed,
        sourcePreview: preview.hash,
        artboards: parsed.artboards.map((b) => ({
          ...b,
          preview: c.hash(versions.get('board:' + b.id)),
          slices: b.slices.map((slice) => ({
            ...slice,
            bytes: c.hash(versions.get('slice:' + slice.layerId))
          }))
        }))
      };
      s.run(
        'INSERT OR REPLACE INTO standalone_parses VALUES(?,?,?,?,?)',
        release,
        hash,
        parsed.document,
        renderer,
        JSON.stringify(manifest)
      );
    }
  };
}
