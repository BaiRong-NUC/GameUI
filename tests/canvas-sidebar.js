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

export async function openReviewPanel(page, name) {
  await page.locator('.review-surface, .review-file-body').first().waitFor();
  if (await page.locator('.review-surface').count()) {
    await page.getByRole('button', { name: '更多操作', exact: true }).click();
  }
  const panel = page.getByRole('button', { name, exact: true });
  if ((await panel.getAttribute('aria-pressed')) !== 'true') await panel.click();
  await page.locator('.review-file-body').waitFor();
}
