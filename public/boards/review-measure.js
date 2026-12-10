import { el } from '../shared/ui.js';

function bounds(rect) {
  return { left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height };
}

// Draw across the shared span, or project the nearest corner for diagonal gaps.
function guideCenter(start, end, otherStart, otherEnd) {
  if (end <= otherStart) return end;
  if (otherEnd <= start) return start;
  return (Math.max(start, otherStart) + Math.min(end, otherEnd)) / 2;
}

export function measureRegion(overlay, board, selected, hovered, length, position) {
  const drawing = document.createDocumentFragment();
  function mark(cls, x, y, width, height) {
    const node = el('i', null, cls);
    position(node, { x, y, width, height });
    drawing.append(node);
    return node;
  }
  function outline(cls, rect) {
    const node = mark(cls, rect.x, rect.y, rect.width, rect.height);
    node.dataset.layerName = rect.name ?? rect.text ?? '';
    return node;
  }
  function distance(edge, a, b, cross) {
    const start = Math.min(a, b);
    const size = Math.abs(b - a);
    const line =
      edge === 'left' || edge === 'right'
        ? mark('review-guide horizontal', start, cross, size, 0)
        : mark('review-guide vertical', cross, start, 0, size);
    line.dataset.edge = edge;
    line.append(el('b', length(size)));
  }

  const target = hovered === selected ? null : hovered;
  if (target) {
    outline('review-hover', target);
    if (!selected) {
      for (const x of [target.x, target.x + target.width])
        mark('review-hover-line vertical', x, 0, 0, board.height);
      for (const y of [target.y, target.y + target.height])
        mark('review-hover-line horizontal', 0, y, board.width, 0);
    }
  }
  if (selected) {
    const box = outline('review-selection', selected);
    const slice = selected.kind === 'slice' && selected.marked;
    if (slice) box.classList.add('review-selection-slice');
    if (!target && slice) {
      const right = selected.x + selected.width,
        bottom = selected.y + selected.height;
      const x = selected.x + selected.width / 2,
        y = selected.y + selected.height / 2;
      if (selected.x > 0) distance('left', 0, selected.x, y);
      if (right < board.width) distance('right', right, board.width, y);
      if (selected.y > 0) distance('top', 0, selected.y, x);
      if (bottom < board.height) distance('bottom', bottom, board.height, x);
    } else if (!target) {
      box.append(
        el('b', length(selected.width), 'selection-width'),
        el('b', length(selected.height), 'selection-height')
      );
    } else {
      const first = bounds(selected),
        second = bounds(target);
      const x = guideCenter(first.left, first.right, second.left, second.right);
      const y = guideCenter(first.top, first.bottom, second.top, second.bottom);
      const horizontalGap =
        Math.max(first.left, second.left) >= Math.min(first.right, second.right);
      const verticalGap = Math.max(first.top, second.top) >= Math.min(first.bottom, second.bottom);
      if (horizontalGap || verticalGap) {
        if (first.right <= second.left) distance('right', first.right, second.left, y);
        else if (second.right <= first.left) distance('left', second.right, first.left, y);
        if (first.bottom <= second.top) distance('bottom', first.bottom, second.top, x);
        else if (second.bottom <= first.top) distance('top', second.bottom, first.top, x);
      } else {
        // Geometric containment includes backgrounds delivered as siblings or slices.
        for (const edge of ['left', 'right', 'top', 'bottom']) {
          if (first[edge] !== second[edge])
            distance(edge, first[edge], second[edge], edge === 'left' || edge === 'right' ? y : x);
        }
      }
    }
  }
  overlay.replaceChildren(drawing);
}
