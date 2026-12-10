export function releaseName(release) {
  return release.displayName || `版本${release.number}`;
}

export function numberedReleaseName(release) {
  const number = `V${release.number}`;
  return release.displayName ? `${number} · ${release.displayName}` : number;
}
