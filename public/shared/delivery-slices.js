export function canDownloadSlices(permissions, release) {
  return (
    permissions.includes('slice') && (Boolean(release.confirmed) || permissions.includes('upload'))
  );
}

// Older packages explicitly listed the PNGs to deliver. Photoshop board imports
// also store PNGs for layer inspection, so only their marked sprites are downloads.
export function deliverySlices(items) {
  const markedBoards = new Set(
    items
      .filter((item) => item.kind === 'board' && (item.inspectMarkedOnly || item.reviewMarkedOnly))
      .map((item) => item.key)
  );
  // A slice-only delivery has an explicit file list. A named mark or a design
  // scale on one entry does not change the policy for the other entries.
  return items.filter(
    (item) => item.kind === 'slice' && (!markedBoards.has(item.board) || item.marked === true)
  );
}
