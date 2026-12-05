import { el, button } from '../shared/ui.js';
import { importDelivery } from '../imports/import-delivery.js';

export function fileNavigation(side, docs, state, perms, project, loadDocs) {
  side.append(el('p', '设计文件', 'rail-label'));
  const nav = el('nav');
  side.append(nav);
  for (const d of docs)
    nav.append(
      button(
        d.name,
        () => {
          Object.assign(state, { doc: d.id, release: null, board: null, tab: 'board' });
          return loadDocs();
        },
        'doc-link' + (d.id === state.doc ? ' selected' : '')
      )
    );
  if (perms.includes('upload'))
    side.append(
      button('＋ 新增设计文件', () => importDelivery(project, null, loadDocs), 'rail-action')
    );
}
