const paths = {
  file: 'M4 2.5h7l4.5 4.5v10.5H4z M11 2.5V7h4.5',
  pixel: 'M3 4.5h14v11H3z M4 14l4-4 3 2 2-3 3 4 M6 7h1',
  'smart-object': 'M3 4h10l3 3v4 M3 4v12h6 M5 13l3-4 3 3 M11 12h6v6h-6z',
  group: 'M2.5 5h5l1.8 2H17v8.5H2.5z',
  shape: 'M5 5h10v10H5z M3.5 3.5h3v3h-3z M13.5 13.5h3v3h-3z',
  text: 'M4 7V4h12v3 M10 4v12 M7 16h6',
  adjustment: 'M10 3a7 7 0 1 1 0 14a7 7 0 1 1 0-14z M10 3v14 M13 6v8 M15 8v4',
  slice: 'M3 7V3h4 M13 3h4v4 M17 13v4h-4 M7 17H3v-4 M7 7h6v6H7z',
  eye: 'M1.5 10s3-6 8.5-6 8.5 6 8.5 6-3 6-8.5 6-8.5-6-8.5-6z M12.4 10a2.4 2.4 0 1 1-4.8 0a2.4 2.4 0 1 1 4.8 0z',
  'eye-off':
    'M2.5 2.5l15 15 M7 4.6A9 9 0 0 1 10 4c5.5 0 8.5 6 8.5 6a17 17 0 0 1-2.5 3.1 M13 15.4a9 9 0 0 1-3 .6c-5.5 0-8.5-6-8.5-6a16 16 0 0 1 3-3.5'
};

export function layerIcon(type) {
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('viewBox', '0 0 20 20');
  icon.setAttribute('aria-hidden', 'true');
  icon.classList.add('layer-icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[type] || paths.pixel);
  icon.append(path);
  return icon;
}
