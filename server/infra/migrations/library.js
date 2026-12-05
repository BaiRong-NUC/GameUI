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
