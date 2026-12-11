export function folderScope() {
  const single = new URLSearchParams(location.search).get('group');
  return history.state?.compareFolders ?? (single ? [single] : []);
}

export function initialFolder(docs, groups, recent) {
  const allowed = new Set(groups.map((group) => String(group.id)));
  allowed.add('none');
  if (allowed.has(recent?.folder)) return recent.folder;
  const byBoard = new Map();
  let latest;
  for (const doc of docs) {
    for (const board of doc.boards) {
      const memberships = board.groupIds ?? [doc.groupId];
      const folder = String(
        (memberships.includes(doc.groupId) ? doc.groupId : memberships[0]) ?? 'none'
      );
      byBoard.set(board.id, folder);
      const update = doc.updatedAt ?? '';
      if (!latest || update > latest.time) latest = { folder, time: update };
    }
  }
  for (const id of recent?.uploads ?? []) if (byBoard.has(id)) return byBoard.get(id);
  return latest?.folder ?? String(groups[0]?.id ?? 'none');
}
