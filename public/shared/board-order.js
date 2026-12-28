// Keep the existing document and layer order for boards with no saved position.
export function sortBoardRows(rows, groupId) {
  const key = groupId ?? 'none';
  const rank = ({ board }) => board?.orderByGroup?.[key] ?? Number.MAX_SAFE_INTEGER;
  return rows.sort((a, b) => rank(a) - rank(b));
}
