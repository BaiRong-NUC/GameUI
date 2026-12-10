const size = { x: 'width', y: 'height' };
const cross = { x: 'y', y: 'x' };

function anchors(board, axis) {
  const start = board[axis],
    length = board[size[axis]];
  return [start, start + length / 2, start + length];
}

function extent(boards, axis) {
  const start = Math.min(...boards.map((b) => b[axis]));
  const end = Math.max(...boards.map((b) => b[axis] + b[size[axis]]));
  return [start, (start + end) / 2, end];
}

// Distances are in document pixels. The caller converts the snap radius from screen pixels.
export function snapMovement(moving, stationary, delta, radius) {
  const offset = { ...delta },
    guides = [];
  for (const axis of ['x', 'y']) {
    const movingAnchors = extent(moving, axis);
    let nearest = radius,
      correction = 0;
    for (const ref of stationary) {
      for (const line of anchors(ref, axis)) {
        for (const anchor of movingAnchors) {
          const gap = line - (anchor + delta[axis]);
          if (Math.abs(gap) < nearest) {
            nearest = Math.abs(gap);
            correction = gap;
          }
        }
      }
    }
    offset[axis] = Math.round(delta[axis] + correction);
  }
  for (const axis of ['x', 'y']) {
    const other = cross[axis],
      [start, , end] = extent(moving, other);
    for (const anchor of extent(moving, axis)) {
      const at = anchor + offset[axis];
      const matches = stationary.filter((b) =>
        anchors(b, axis).some((v) => Math.abs(v - at) <= 0.5)
      );
      if (!matches.length) continue;
      const [from, , to] = extent(matches, other);
      guides.push({
        axis,
        at,
        from: Math.min(from, start + offset[other]),
        to: Math.max(to, end + offset[other])
      });
    }
  }
  return { offset, guides };
}

export function alignPositions(boards, axis, alignment) {
  if (boards.length < 2) return boards;
  const [start, center, end] = extent(boards, axis);
  if (alignment === 'distribute' || alignment === 'arrange') {
    const other = cross[axis];
    const ordered = [...boards].sort(
      (a, b) => a[axis] - b[axis] || a[other] - b[other] || a.id - b.id
    );
    if (alignment === 'distribute' && ordered.length < 3) return ordered;
    const first = ordered[0],
      last = ordered.at(-1);
    const span = last[axis] + last[size[axis]] - first[axis];
    const occupied = ordered.reduce((sum, b) => sum + b[size[axis]], 0);
    const availableGap = (span - occupied) / (ordered.length - 1);
    const gap =
      alignment === 'distribute' && availableGap >= 1
        ? availableGap
        : Math.max(32, Math.round(occupied / ordered.length / 8));
    const [crossStart] = extent(boards, other);
    let next = first[axis];
    return ordered.map((b) => {
      const position = { ...b, [axis]: Math.round(next) };
      if (alignment === 'arrange') position[other] = crossStart;
      next += b[size[axis]] + gap;
      return position;
    });
  }
  return boards.map((b) => {
    const length = b[size[axis]];
    const at =
      alignment === 'start' ? start : alignment === 'center' ? center - length / 2 : end - length;
    return { ...b, [axis]: Math.round(at) };
  });
}
