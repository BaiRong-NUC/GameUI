export async function openCanvasBoard(page, boardId) {
  const card =
    boardId == null
      ? page.locator('.doc-artboard').first()
      : page.locator(`.doc-artboard[data-board-id="${boardId}"]`);
  const id = await card.getAttribute('data-board-id');
  await card.dblclick();
  await page.waitForURL((url) => url.searchParams.get('board') === id);
  await page.locator('.review-surface').waitFor();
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
