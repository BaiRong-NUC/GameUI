const hex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v);

function textMetrics(style, scale = 1) {
  return {
    ...(Number.isFinite(style.tracking) && { tracking: style.tracking }),
    ...(style.autoLeading === true
      ? { autoLeading: true }
      : Number.isFinite(style.leading) && { leading: style.leading * scale }),
    ...(Number.isFinite(style.verticalAlignment) && { verticalAlignment: style.verticalAlignment }),
    ...(typeof style.verticalAlignment === 'string' &&
      style.verticalAlignment.trim() && {
        verticalAlignment: style.verticalAlignment.trim().slice(0, 60)
      })
  };
}

export function psdTextMetadata(data) {
  const text = data.text || '';
  const scale = Math.hypot(data.transform?.[2] ?? 0, data.transform?.[3] ?? 1);
  function fields(style) {
    const rgb = style.fillColor;
    const bytes = rgb && [rgb.r, rgb.g, rgb.b];
    if (bytes && Number.isFinite(rgb.a) && rgb.a !== 255) bytes.push(rgb.a);
    return {
      font: style.font?.name,
      fontSize: Number.isFinite(style.fontSize) ? style.fontSize * scale : undefined,
      color: bytes?.every(Number.isFinite)
        ? '#' +
          bytes
            .map((n) =>
              Math.round(Math.max(0, Math.min(255, n)))
                .toString(16)
                .padStart(2, '0')
            )
            .join('')
        : undefined
    };
  }
  const runs = [];
  let from = 0;
  for (const run of data.styleRuns || []) {
    const to = Math.min(text.length, from + run.length);
    const style = { ...data.style, ...run.style };
    if (to > from) runs.push({ from, to, ...fields(style), ...textMetrics(style, scale) });
    from = to;
  }
  return {
    type: 'text',
    text,
    alignment: data.paragraphStyle?.justification,
    ...(data.verticalAlignment != null && { verticalAlignment: data.verticalAlignment }),
    ...fields({ ...data.style, ...data.styleRuns?.[0]?.style }),
    ...textMetrics(data.style || {}, scale),
    ...(runs.length && { textStyles: runs })
  };
}
export function textMetadata(b) {
  const text = String(b.text ?? '');
  const strokeWidth =
    b.strokeWidth === null || b.strokeWidth === undefined || b.strokeWidth === ''
      ? null
      : Number(b.strokeWidth);
  if (strokeWidth !== null && (!Number.isFinite(strokeWidth) || strokeWidth < 0))
    throw Error('描边厚度无效');
  const strokeColor = b.strokeColor || '';
  if (strokeColor && !hex(strokeColor)) throw Error('描边颜色格式无效');
  const styles = b.textStyles ?? [];
  if (!Array.isArray(styles)) throw Error('文字样式段无效');
  const textStyles = styles.map((s) => {
    if (
      !Number.isInteger(s.from) ||
      !Number.isInteger(s.to) ||
      s.from < 0 ||
      s.to < s.from ||
      s.to > text.length + 1 ||
      !Number.isFinite(s.fontSize) ||
      s.fontSize < 0 ||
      !hex(s.color)
    )
      throw Error('文字样式段无效');
    return {
      from: s.from,
      to: s.to,
      font: String(s.font || '').slice(0, 120),
      fontSize: s.fontSize,
      color: s.color,
      ...textMetrics(s)
    };
  });
  return { text, strokeWidth, strokeColor, textStyles, ...textMetrics(b) };
}
