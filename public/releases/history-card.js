import { avatar } from '../identity/avatars.js';
import { signature } from '../identity/signature.js';
import { el, time } from '../shared/ui.js';
import { storageLabel } from './storage-usage.js';
import { releaseName } from './release-name.js';

export function historyCardContent(release) {
  const title = el('span', null, 'history-title');
  title.append(el('strong', releaseName(release)));
  if (release.boardRename) title.append(el('small', release.boardRename));
  if (!release.confirmed) title.append(el('small', '草稿', 'branch-draft'));
  const author = el('span', null, 'history-author');
  author.append(
    avatar({ id: release.author, name: release.authorName }),
    el('span', signature(release.authorName, release.authorRemoved))
  );
  const date = new Date(release.created);
  const stamp = el('time', time(release.created));
  if (date.toDateString() === new Date().toDateString())
    stamp.textContent = date.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  stamp.dateTime = release.created;
  stamp.title = date.toLocaleString('zh-CN');
  const meta = el('span', null, 'history-card-meta');
  meta.append(stamp, storageLabel(release.id, 'timeline-storage'));
  return [title, author, meta];
}
