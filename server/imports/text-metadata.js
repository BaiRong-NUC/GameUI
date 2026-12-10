const hex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v);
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
      ...(Number.isFinite(s.tracking) && { tracking: s.tracking }),
      ...(s.autoLeading === true
        ? { autoLeading: true }
        : Number.isFinite(s.leading) && { leading: s.leading })
    };
  });
  return { text, strokeWidth, strokeColor, textStyles };
}
