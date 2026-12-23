export function canDownloadSlices(permissions, release) {
  return (
    permissions.includes('slice') && (Boolean(release.confirmed) || permissions.includes('upload'))
  );
}

// The plugin and PSD importer use <name>_<layer key>.png inside the delivery.
// Check both fields so an artist's own suffix (even one equal to the key) survives.
export function assetDownloadPath(item) {
  const { path, key, name } = item;
  if (item.kind !== 'slice' || !key || !path || !name) return path;
  const suffix = `_${key}.png`;
  if (!path.endsWith(suffix)) return path;
  const start = path.lastIndexOf('/') + 1;
  const stored = path.slice(start, -suffix.length);
  const safe = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  // The plugin limits its ZIP entry to 70 characters. Older entries may include the mark.
  if (
    stored !== safe &&
    stored !== safe.slice(0, 70) &&
    !(item.marked && stored.replace(/^-[hs]-/i, '') === safe)
  )
    return path;
  const layer = item.marked ? safe.replace(/^-[hs]-/i, '') : safe;
  const base =
    layer
      .trim()
      .replace(/\.png$/i, '')
      .replace(/[. ]+$/, '') || 'slice';
  // Removing a key can expose a reserved Windows device name such as CON.png.
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base);
  return path.slice(0, start) + (reserved ? '_' : '') + base + '.png';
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
