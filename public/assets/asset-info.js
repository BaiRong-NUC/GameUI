export const kindName = { board: '画板', slice: '切图', source: '源稿' };
export const assetUrl = (rid, aid, action = 'preview') =>
  `/api/releases/${rid}/assets/${aid}/${action}`;
