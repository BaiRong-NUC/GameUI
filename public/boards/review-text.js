// Both Photoshop text ranges and NSRange use UTF-16. Older descriptors can
// repeat a paragraph range or include a final end-of-text marker.
export function reviewTextRuns(item) {
  const runs = [];
  const end = item.text?.length || 0;
  let cursor = 0;
  function append(style, from, to) {
    const next = { ...item, ...style, from, to };
    if (Number.isFinite(style?.leading)) next.autoLeading = style.autoLeading === true;
    const last = runs.at(-1);
    if (last && sameStyle(last, next)) last.to = to;
    else runs.push(next);
  }
  for (const run of item.textStyles || []) {
    const from = Math.max(cursor, run.from),
      to = Math.min(end, run.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || to <= from) continue;
    if (cursor < from) append(null, cursor, from);
    append(run, from, to);
    cursor = to;
  }
  if (cursor < end || !runs.length) append(null, cursor, end);
  return runs;
}

function sameStyle(a, b) {
  const keys = ['font', 'fontStyle', 'fontSize', 'alignment', 'verticalAlignment'];
  const leading = (s) => (s.autoLeading ? undefined : s.leading);
  const color = (s) => (typeof s.color === 'string' ? s.color.toUpperCase() : s.color);
  return (
    keys.every((k) => a[k] === b[k]) &&
    color(a) === color(b) &&
    (a.tracking ?? 0) === (b.tracking ?? 0) &&
    leading(a) === leading(b)
  );
}
