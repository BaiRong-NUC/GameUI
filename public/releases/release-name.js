export function releaseName(release) {
  return release.displayName || `版本${release.number}`;
}

export function numberedReleaseName(release) {
  const number = `V${release.number}`;
  return [number, release.displayName, release.boardRename].filter(Boolean).join(' · ');
}
