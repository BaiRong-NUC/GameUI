import { signature } from '../identity/signature.js';
import { el, button, time, modal, close } from '../shared/ui.js';
import { actionMenu } from '../shared/action-menu.js';
import { compare } from './comparison.js';
import { canRemoveRelease, removeReleaseButton } from './release-removal.js';
import { storageLabel, loadStorage } from './storage-usage.js';
import { versionGraph } from './version-graph.js';

import { branchLayout } from './branch-layout.js';
import { railLines } from './branch-rail.js';
import { commitPreview } from './commit-preview.js';

export function releaseRail(doc, row, user, project, selectRelease, loadDocs, viewBoard) {
  const rail = el('aside', null, 'branch-rail');
  const head = el('header'),
    tree = el('div', null, 'branch-tree');
  function actions(r, prefix) {
    if (!canRemoveRelease(user, r, project)) return [];
    const more = el('button', '···', 'branch-more');
    more.type = 'button';
    more.setAttribute('aria-label', `V${r.number} 版本操作`);
    const menu = actionMenu(more, `${prefix}-release-${r.id}`);
    const remove = removeReleaseButton(r, loadDocs);
    remove.addEventListener('click', () => menu.hidePopover(), { capture: true });
    menu.append(remove);
    return [more, menu];
  }
  const key = `gameui:branch-order:${user.id}:${doc.id}`;
  let preferred = [];
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) preferred = saved;
  } catch {
    /* Use the default order when preferences are unavailable. */
  }
  let layout = branchLayout(doc.releases, preferred);
  const cards = new Map();
  const preview = commitPreview(row);
  function reorder(tips) {
    layout = branchLayout(doc.releases, tips);
    try {
      localStorage.setItem(key, JSON.stringify(layout.lanes.flat().map((node) => node.release.id)));
    } catch {
      /* In-memory sorting is still available. */
    }
    drawRail();
    return layout;
  }
  function expand() {
    const sheet = modal(doc.releases.length === 1 ? '版本详情' : '完整版本分支图');
    const graph = versionGraph(
      doc.releases,
      (r) => {
        close();
        return selectRelease(r.id);
      },
      (r) => actions(r, 'full'),
      undefined,
      { layout, reorder, preview }
    );
    sheet.append(graph.panel);
    graph.select(row);
    loadStorage(sheet, doc.id);
  }
  head.append(el('h2', '版本分支'), button('⤢ 展开', expand, 'expand-graph'));
  function makeCard(node) {
    const r = node.release,
      parent = node.parent?.release;
    const origin = parent
      ? `源自 V${parent.number}`
      : r.parentNumber === 0
        ? '起始版本'
        : '底本不可见';
    const card = el('div', null, 'branch-card');
    const pick = button('', () => selectRelease(r.id), 'branch-select');
    pick.setAttribute(
      'aria-label',
      `V${r.number}，${origin}，${r.note || '未填写版本说明'}，${r.confirmed ? '已确认' : '草稿'}`
    );
    if (r.id === row.id) {
      pick.setAttribute('aria-current', 'true');
      card.classList.add('selected');
    }
    const top = el('span', null, 'branch-title');
    const note = el('span', r.note || origin, 'branch-note');
    top.append(
      el('strong', `V${r.number}`),
      note,
      el(
        'small',
        r.confirmed ? '已确认' : '草稿',
        r.confirmed ? 'branch-confirmed' : 'branch-draft'
      )
    );
    const meta = el(
      'small',
      `${signature(r.authorName, r.authorRemoved)} · ${time(r.created)} · `,
      'branch-meta'
    );
    meta.append(storageLabel(r.id, 'timeline-storage'));
    pick.append(top, meta);

    preview(pick, r, parent);
    card.append(pick, ...actions(r, 'rail'));
    return card;
  }
  const list = el('div', null, 'branch-rows');
  tree.append(list);
  function drawRail() {
    const svg = railLines(layout.lanes, layout.nodes.get(row.number));
    list.replaceChildren(svg);
    list.style.setProperty('--track-width', svg.getAttribute('width') + 'px');
    for (const [i, path] of layout.lanes.entries())
      for (const node of path) {
        const id = node.release.id;
        if (!cards.has(id)) cards.set(id, makeCard(node));
        const card = cards.get(id);
        card.classList.toggle('lane-start', i > 0 && node === path[0]);
        list.append(card);
      }
  }
  drawRail();
  const footer = el('footer');
  footer.append(storageLabel(null, 'graph-storage-total'));
  const open = el('a', `查看 V${row.number} 画板`);
  function updateBoardLink() {
    const url = new URL(location.href);
    url.searchParams.set('tab', 'board');
    url.searchParams.set('version', row.id);
    open.href = url.href;
    open.textContent = `查看 V${row.number} 画板`;
  }
  updateBoardLink();
  if (viewBoard)
    open.onclick = (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      viewBoard();
    };
  footer.append(open);
  rail.append(head, tree, footer);
  return {
    rail,
    select(next) {
      const oldCard = cards.get(row.id),
        newCard = cards.get(next.id);
      oldCard.classList.remove('selected');
      oldCard.querySelector('.branch-select').removeAttribute('aria-current');
      newCard.classList.add('selected');
      newCard.querySelector('.branch-select').setAttribute('aria-current', 'true');
      row = next;
      list.querySelector('svg').replaceWith(railLines(layout.lanes, layout.nodes.get(row.number)));
      updateBoardLink();
    }
  };
}

export function timeline(body, doc, row, user, project, selectRelease, loadDocs) {
  const workspace = el('div', null, 'release-workspace'),
    detail = el('section', null, 'change-panel');
  const branches = releaseRail(doc, row, user, project, selectRelease, loadDocs);
  workspace.append(branches.rail, detail);
  body.append(workspace);
  compare(detail, doc, row);
  return async function prepareSelection(next) {
    const content = document.createDocumentFragment();
    await compare(content, doc, next);
    return () => {
      branches.select(next);
      detail.replaceChildren(content);
    };
  };
}
