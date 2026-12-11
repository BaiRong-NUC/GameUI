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
  const button = (name) => page.getByRole('button', { name, exact: true });
  if (['检查与编辑', '历史版本', '评论列表'].includes(name)) {
    if (await button('返回画板').isVisible()) await button('返回画板').click();
    const tool = button(name === '检查与编辑' ? /^切图(下载|预览)$/ : name);
    await tool.waitFor();
    if ((await tool.getAttribute('aria-pressed')) !== 'true') await tool.click();
    if (name === '检查与编辑') {
      await button(/^(检查与编辑|图层检查)$/).click();
      await page.locator('.slice-workspace .layer-inspector').waitFor();
    }
    return;
  }
  if (await page.locator('.review-surface').count()) await button('更多操作').click();
  const panel = button(name);
  if ((await panel.getAttribute('aria-pressed')) !== 'true') await panel.click();
  await page.locator('.review-file-body').waitFor();
}

export async function returnToCanvas(page) {
  const back = page.getByRole('button', { name: '返回画板', exact: true });
  if (await back.isVisible()) await back.click();
  await page.getByRole('button', { name: '返回项目画布', exact: true }).click();
  await page.locator('.canvas-shell').waitFor();
}
