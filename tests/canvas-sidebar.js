export function documentRows(page, name) {
  const rows = page.locator('.canvas-board-row');
  return name
    ? rows.filter({ has: page.getByText(`打开设计文件 ${name}`, { exact: true }) })
    : rows;
}

export async function openCanvasDocument(page, name) {
  const row = documentRows(page, name).first();
  await row.getByRole('button', { name: /的更多操作$/ }).click();
  await row.getByRole('button', { name: /^打开设计文件 / }).click();
}
