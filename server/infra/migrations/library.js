export function migrateLibrary(db) {
  const leadColumn = db
    .prepare("SELECT pk FROM pragma_table_info('project_leads') WHERE name='uid'")
    .get();
  const leadTable = `CREATE TABLE project_leads(pid INTEGER NOT NULL, uid INTEGER NOT NULL,
      PRIMARY KEY(pid,uid), FOREIGN KEY(pid,uid) REFERENCES members(pid,uid) ON DELETE CASCADE)`;
  if (leadColumn) {
    if (!leadColumn.pk)
      db.exec(`ALTER TABLE project_leads RENAME TO old_project_leads;
      ${leadTable}; INSERT INTO project_leads SELECT pid,uid FROM old_project_leads;
      DROP TABLE old_project_leads`);
    return;
  }
  db.exec(`${leadTable};
    INSERT INTO project_leads(pid,uid)
      SELECT m.pid,min(m.uid) FROM members m JOIN projects p ON p.id=m.pid
      LEFT JOIN users u ON u.id=m.uid WHERE m.role='owner'
      GROUP BY m.pid HAVING count(*)=1 AND count(u.id)=1;
    CREATE TABLE document_groups(
      id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL REFERENCES projects,
      name TEXT NOT NULL COLLATE NOCASE, UNIQUE(pid,name));
    ALTER TABLE documents ADD COLUMN groupId INTEGER REFERENCES document_groups ON DELETE SET NULL;
    CREATE INDEX documents_group ON documents(groupId);`);
}

export function migrateDesignCreators(db) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('documents') WHERE name='creatorId'").get())
    db.exec(`ALTER TABLE documents ADD COLUMN creatorId INTEGER REFERENCES users(id);
      UPDATE documents SET creatorId=(SELECT author FROM releases WHERE doc=documents.id AND number=1)`);
  if (
    !db.prepare("SELECT 1 FROM pragma_table_info('document_groups') WHERE name='creatorId'").get()
  )
    db.exec('ALTER TABLE document_groups ADD COLUMN creatorId INTEGER REFERENCES users(id)');
}

export function migrateNestedGroups(db) {
  if (db.prepare("SELECT 1 FROM pragma_table_info('document_groups') WHERE name='parentId'").get())
    return;
  // Dropping the old table clears documents.groupId via ON DELETE SET NULL.
  // Keep these links and the high-water mark inside the migration transaction.
  db.exec(`CREATE TEMP TABLE previous_group_links AS SELECT id,groupId FROM documents WHERE groupId IS NOT NULL;
    CREATE TABLE nested_groups(id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL REFERENCES projects,
      name TEXT NOT NULL COLLATE NOCASE, creatorId INTEGER REFERENCES users(id), parentId INTEGER REFERENCES nested_groups(id));
    INSERT INTO nested_groups(id,pid,name,creatorId) SELECT id,pid,name,creatorId FROM document_groups;
    UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name='document_groups'),0)) WHERE name='nested_groups';
    DROP TABLE document_groups;
    ALTER TABLE nested_groups RENAME TO document_groups;
    CREATE UNIQUE INDEX sibling_group_names ON document_groups(pid,coalesce(parentId,0),name);
    CREATE INDEX child_groups ON document_groups(parentId);
    UPDATE documents SET groupId=l.groupId FROM previous_group_links l WHERE documents.id=l.id;
    DROP TABLE previous_group_links`);
}

export function migrateCreatorNumbers(db) {
  if (db.prepare("SELECT 1 FROM pragma_table_info('documents') WHERE name='creatorNumber'").get())
    return;
  db.exec(`ALTER TABLE documents ADD COLUMN creatorNumber INTEGER;
    WITH numbered AS (SELECT id,row_number() OVER (PARTITION BY pid,creatorId ORDER BY id) AS n
      FROM documents WHERE creatorId IS NOT NULL)
    UPDATE documents SET creatorNumber=numbered.n FROM numbered WHERE documents.id=numbered.id;
    CREATE TABLE document_creator_counters(pid INTEGER NOT NULL REFERENCES projects,
      uid INTEGER NOT NULL REFERENCES users, lastNumber INTEGER NOT NULL, PRIMARY KEY(pid,uid));
    INSERT INTO document_creator_counters SELECT pid,creatorId,max(creatorNumber)
      FROM documents WHERE creatorId IS NOT NULL GROUP BY pid,creatorId;`);
}
