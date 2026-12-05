import { signature } from '../identity/signature.js';
import { el, button, time } from '../shared/ui.js';
import { summary } from './comparison.js';
import { canRemoveRelease, removeReleaseButton } from './release-removal.js';
import { storageLabel } from './storage-usage.js';

export function timeline(body, doc, row, user, selectRelease, loadDocs) {
  summary(body, row);
  const log = el('section', null, 'log');
  log.append(el('h3', '交付时间线'));
  for (const r of doc.releases) {
    const line = el('article', null, 'history-line');
    line.append(
      button(`V${r.number} · ${r.note}`, () => selectRelease(r.id)),
      storageLabel(r.id, 'timeline-storage'),
      el(
        'p',
        `${signature(r.authorName, r.authorRemoved)} · ${time(r.created)} · ${r.confirmed ? '由 ' + signature(r.confirmerName, r.confirmerRemoved) + ' 于 ' + time(r.confirmed) + ' 确认' : '草稿'}`,
        'muted'
      )
    );
    if (doc.canEdit && canRemoveRelease(user, r)) line.append(removeReleaseButton(r, loadDocs));
    log.append(line);
  }
  body.append(log);
}
