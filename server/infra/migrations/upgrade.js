export function upgrade(db, transaction) {
  transaction(() => {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('releases') WHERE name='revision'").get())
      db.exec('ALTER TABLE releases ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
  });
  transaction(() => {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='removed'").get())
      db.exec('ALTER TABLE users ADD COLUMN removed INTEGER NOT NULL DEFAULT 0');
  });
  transaction(() => {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('releases') WHERE name='sourceNumber'").get())
      db.exec('ALTER TABLE releases ADD COLUMN sourceNumber INTEGER');
  });
  transaction(() => {
    if (db.prepare("SELECT 1 FROM pragma_table_info('releases') WHERE name='parentNumber'").get())
      return;
    // Zero identifies a new root. Legacy gaps without an explicit source have unknown ancestry.
    db.exec(`ALTER TABLE releases ADD COLUMN parentNumber INTEGER;
      UPDATE releases AS r SET parentNumber=coalesce(sourceNumber, CASE WHEN number=1 THEN 0 ELSE
        (SELECT p.number FROM releases p WHERE p.doc=r.doc AND p.number=r.number-1) END)`);
  });
  // Earlier deletions left the old parent's number in each surviving child.
  transaction(() =>
    db.exec(`UPDATE releases AS child SET parentNumber=0
    WHERE parentNumber>0 AND NOT EXISTS (SELECT 1 FROM releases AS parent
      WHERE parent.doc=child.doc AND parent.number=child.parentNumber)`)
  );
  transaction(() => {
    if (
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='draft_comparison_bases'")
        .get()
    )
      return;
    // Keep the original base ID after that release is removed. Only the draft owns this row.
    db.exec(`CREATE TABLE draft_comparison_bases(
        release INTEGER PRIMARY KEY REFERENCES releases ON DELETE CASCADE,
        base INTEGER);
      CREATE TRIGGER remember_draft_base AFTER INSERT ON releases WHEN NEW.confirmed IS NULL BEGIN
        INSERT INTO draft_comparison_bases VALUES(NEW.id, (
          SELECT id FROM releases WHERE doc=NEW.doc AND number<NEW.number AND confirmed IS NOT NULL
          ORDER BY number DESC LIMIT 1));
      END;
      -- A gap since the last confirmation in a pre-upgrade database could have been
      -- a confirmed release. Leave that draft unknown until the client sends its base.
      WITH history AS (
        SELECT id,doc,number,confirmed,row_number() OVER timeline AS position,
          max(CASE WHEN confirmed IS NOT NULL THEN number END) OVER timeline AS baseNumber
        FROM releases WINDOW timeline AS (PARTITION BY doc ORDER BY number)
      )
      INSERT INTO draft_comparison_bases(release,base)
      SELECT d.id,b.id FROM history d LEFT JOIN history b ON b.doc=d.doc AND b.number=d.baseNumber
      WHERE d.confirmed IS NULL AND d.number-coalesce(b.number,0)=d.position-coalesce(b.position,0)`);
  });
  transaction(() => {
    // A stale DELETE must never address a new comment that reused the old maximum id.
    const existing = db
      .prepare("SELECT sql FROM sqlite_schema WHERE name='comments' AND type='table'")
      .get();
    if (existing && /\bAUTOINCREMENT\b/i.test(existing.sql)) return;
    if (existing) db.exec('ALTER TABLE comments RENAME TO comments_before_autoincrement');
    db.exec(
      `CREATE TABLE comments(id INTEGER PRIMARY KEY AUTOINCREMENT,release INTEGER REFERENCES releases,board INTEGER REFERENCES assets,uid INTEGER REFERENCES users,body TEXT,x REAL,y REAL,w REAL,h REAL,created TEXT NOT NULL)`
    );
    if (existing) {
      const columns = 'id,release,board,uid,body,x,y,w,h,created';
      db.exec(`INSERT INTO comments(${columns}) SELECT ${columns} FROM comments_before_autoincrement;
        DROP TABLE comments_before_autoincrement`);
    }
  });
}
