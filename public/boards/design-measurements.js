// Geometry, image files, and hit testing use source pixels. Convert only labels.
export function designMeasurements(scale) {
  const unit = { ios: 'pt', android: 'dp', web: 'CSS px' }[scale?.platform] || 'px';
  const value = (pixels) => (scale ? Number((pixels / scale.factor).toFixed(2)) : pixels);
  const length = (pixels) => `${value(pixels)} ${unit}`;
  const size = (w, h) => `${value(w)} × ${length(h)}`;
  const font = (pixels) =>
    scale?.platform === 'android' ? `${value(pixels)} sp（默认字号）` : length(pixels);
  function boardSize(w, h) {
    if (!scale) return size(w, h);
    const platform = { ios: 'iOS', android: 'Android', web: 'Web' }[scale.platform];
    return `${size(w, h)} · ${platform} ${scale.factor}x · 原图 ${w} × ${h} px`;
  }
  return { value, length, size, font, boardSize };
}
