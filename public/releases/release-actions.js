import { actionDialog, dialogForm } from '../shared/action-dialog.js';
import { actionMenu } from '../shared/action-menu.js';
import { api, button, close, el, field, input, notice } from '../shared/ui.js';
import { canRemoveRelease, removeReleaseButton } from './release-removal.js';
import { releaseName } from './release-name.js';

function renameRelease(release, reload) {
  const body = actionDialog(`重命名版本 V${release.number}`);
  const name = input('displayName', 'text', releaseName(release));
  name.required = true;
  name.maxLength = 120;
  dialogForm(body, [field('版本名称', name)], '保存名称', '正在保存…', async (values) => {
    const displayName = values.get('displayName').trim();
    try {
      await api(
        `/releases/${release.id}`,
        { displayName, previous: release.displayName ?? null },
        'PATCH'
      );
    } catch (error) {
      if (error.status === 404 || error.status === 409) {
        if (body.closest('dialog[open]')) close();
        await reload();
        notice(error.message);
        return;
      }
      throw error;
    }
    if (body.closest('dialog[open]')) close();
    await reload();
  });
  name.focus();
  name.select();
}

function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const line = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  line.setAttribute('d', path);
  svg.append(line);
  return svg;
}

export function releaseActions(release, user, project, reload, prefix) {
  if (!canRemoveRelease(user, release, project)) return [];
  const more = el('button', '···', 'branch-more');
  more.type = 'button';
  more.setAttribute('aria-label', `V${release.number} 版本操作`);
  const menu = actionMenu(more, `${prefix}-release-${release.id}`);
  menu.classList.add('release-actions');
  const rename = button('重命名', () => renameRelease(release, reload));
  const remove = removeReleaseButton(release, reload, '删除');
  rename.setAttribute('aria-label', `重命名 V${release.number}`);
  remove.setAttribute('aria-label', `删除 V${release.number}`);
  rename.prepend(
    icon('M4 15.5 14.8 3.6a2 2 0 0 1 2.8-.1l2 1.8a2 2 0 0 1 .1 2.8L8.8 20 3 21zM13.1 5.5l4.9 4.4')
  );
  remove.prepend(icon('M3.5 6h17M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 9l1 11h10l1-11'));
  menu.addEventListener(
    'click',
    (event) => {
      if (event.target.closest('button')) menu.hidePopover();
    },
    { capture: true }
  );
  menu.append(rename, remove);
  return [more, menu];
}
