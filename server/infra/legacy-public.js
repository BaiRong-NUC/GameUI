// Old HTML and cached ES modules may still request these public URLs. Redirect so
// relative imports and CSS URLs resolve against the canonical resource.
const paths = new Map([
  ['/actions.js', '/compat/actions.js'],
  ['/assets.js', '/compat/assets.js'],
  ['/board-comments.js', '/comments/board-comments.js'],
  ['/board.js', '/boards/board.js'],
  ['/canvas-view.js', '/boards/canvas-view.js'],
  ['/confirm.js', '/releases/confirm.js'],
  ['/existing-account-picker.js', '/settings/existing-account-picker.js'],
  ['/expedition-terrain.webp', '/identity/expedition-terrain.webp'],
  ['/import-scope.js', '/imports/import-scope.js'],
  ['/inspector.css', '/compat/inspector.css'],
  ['/members.js', '/compat/members.js'],
  ['/packs.js', '/releases/packs.js'],
  ['/project-navigation.css', '/compat/project-navigation.css'],
  ['/project-navigation.js', '/project-library/project-navigation.js'],
  ['/release-removal.js', '/releases/release-removal.js'],
  ['/ui.js', '/compat/ui.js'],
  ['/workspace-invites.js', '/compat/workspace-invites.js']
]);

export function legacyPublicPaths(req, res, next) {
  const target = paths.get(req.path);
  if (!target || !['GET', 'HEAD'].includes(req.method)) return next();
  res.redirect(307, req.baseUrl + target + req.url.slice(req.path.length));
}
