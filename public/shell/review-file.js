import { api, apiUrl, el, button, link, select, modal, close, handle, time } from '../shared/ui.js';
import { actionMenu } from '../shared/action-menu.js';
import { signature } from '../identity/signature.js';
import { timeline } from '../releases/timeline.js';
import { loadStorage } from '../releases/storage-usage.js';
import { confirmDelivery } from '../releases/confirm.js';
import { canRemoveRelease, removeReleaseButton } from '../releases/release-removal.js';
import { assetView } from '../assets/assets.js';
import { sliceEditor } from '../assets/slice-editor.js';
import { canDownloadSlices, deliverySlices } from '../shared/delivery-slices.js';
import { loadingState, loadFailure } from '../shared/loading.js';

const panels = { assets: '源稿与素材', compare: '版本比较' };

export function filePanelActions(menu, { openFilePanel }, run) {
  if (menu.querySelector('[data-file-panel]')) return;
  for (const [key, label] of Object.entries(panels)) {
    const action = button(label, () => {
      menu.hidePopover();
      return run(() => openFilePanel(key));
    });
    action.dataset.filePanel = key;
    menu.append(action);
  }
}

export function reviewFile(root, context) {
  const { project, user, doc, board, boards, openDesign, openFilePanel, openVersion, reload } =
    context;
  let { row, tab } = context;
  const perms = project.permissions;
  const shell = el('main', null, 'review-shell review-file');
  const top = el('header', null, 'review-top');
  let pendingVersion;
  function openTab(next) {
    return pendingVersion ? openVersion(pendingVersion, next) : openFilePanel(next);
  }
  const back = board
    ? button('返回画板', () => openTab('board'))
    : button('返回项目画布', () => openDesign(null));
  back.className = 'review-return';
  top.append(back);
  const content = el('section', null, 'review-file-content');
  shell.append(top, content);
  root.append(shell);
  if (context.status || !row) {
    if (context.retry) content.append(loadFailure(context.status, context.retry));
    else if (context.status) content.append(loadingState(context.status));
    else content.append(el('p', '此设计文件暂无交付版本。', 'review-file-empty'));
    return () => {};
  }
  if (tab === 'board') tab = 'assets';
  if (tab === 'release') tab = 'compare';
  for (const [key, label] of Object.entries(panels)) {
    const choice = button(label, () => openTab(key), 'review-tab');
    choice.setAttribute('aria-pressed', String(key === tab));
    top.append(choice);
  }
  const title = el('div', null, 'review-file-heading');
  title.append(el('h1', doc.name));
  const actions = el('div', null, 'heading-actions');
  const body = el('section', null, 'review-file-body');
  if (doc.creatorName)
    title.append(
      el('small', `文件创建人 · ${signature(doc.creatorName, doc.creatorRemoved)}`, 'muted')
    );
  content.append(title, actions, body);
  let version,
    prepareSelection,
    selectionRequest = 0;
  async function pickRelease(id) {
    if (!prepareSelection) return openVersion(id, tab);
    const request = ++selectionRequest;
    const origin = location.href;
    const current = () =>
      request === selectionRequest && body.isConnected && !shell.inert && location.href === origin;
    version.value = row.id;
    pendingVersion = id === row.id ? null : id;
    if (id === row.id) return;
    try {
      const next = await api('/releases/' + id);
      if (!current()) return;
      const summary = doc.releases.find((r) => r.id === id);
      if (
        !summary ||
        ['parentNumber', 'confirmed', 'revision'].some((key) => summary[key] !== next[key])
      )
        return openVersion(id, tab);
      const apply = await prepareSelection(next);
      if (!current()) return;
      // The rail's links are derived from the address of the selected release.
      if (!context.selectComparedVersion(next)) return;
      row = next;
      apply();
      updateHeading();
    } catch (error) {
      if (!current()) return;
      if ([401, 403, 404].includes(error.status)) return reload();
      throw error;
    } finally {
      if (request === selectionRequest) pendingVersion = null;
    }
  }
  function updateHeading() {
    actions.replaceChildren();
    title.querySelector('.release-meta')?.remove();
    version = select(
      doc.releases.map((r) => [r.id, `交付 V${r.number} · ${r.confirmed ? '已确认' : '草稿'}`]),
      row.id
    );
    version.setAttribute('aria-label', '交付版本');
    version.onchange = handle(() => pickRelease(Number(version.value)));
    if (tab !== 'assets') actions.append(version);
    const latest = doc.releases[0];
    const pending = doc.releases.find((r) => !r.confirmed && !r.supersededDraft);
    if (pending && row.id !== pending.id)
      actions.append(button(`查看 V${pending.number} 待确认草稿`, () => pickRelease(pending.id)));
    else if (row.id !== latest.id)
      actions.append(button(`返回最新版 V${latest.number}`, () => pickRelease(latest.id)));
    if (doc.canEdit && perms.includes('confirm') && row.id === pending?.id)
      actions.append(
        button(`确认交付 V${row.number}`, () => confirmDelivery(row, doc.name, reload), 'primary')
      );
    if (!row.confirmed && canRemoveRelease(user, row, project)) {
      const more = el('button', '···', 'release-more');
      more.type = 'button';
      more.title = '更多草稿操作';
      more.setAttribute('aria-label', more.title);
      const menu = actionMenu(more, 'draft-actions');
      const remove = removeReleaseButton(row, reload, `删除 V${row.number} 草稿`);
      remove.addEventListener('click', () => menu.hidePopover(), { capture: true });
      menu.append(remove);
      actions.append(more, menu);
    }
    if (
      tab !== 'assets' &&
      canDownloadSlices(perms, row) &&
      deliverySlices(row.items).some((item) => !item.hidden)
    )
      actions.append(
        link(
          `下载${row.confirmed ? '交付' : '草稿'} V${row.number} 切图包`,
          apiUrl(`/releases/${row.id}/slices.zip`),
          'button primary'
        )
      );
    const meta = el('div', null, 'release-meta');
    meta.append(
      el(
        'span',
        row.confirmed ? '● 已确认交付' : '● 草稿待确认',
        row.confirmed ? 'status released' : 'status draft'
      ),
      el(
        'span',
        `${row.id === doc.releases[0].id ? '当前最新版' : '历史版本'} V${row.number}　${signature(row.authorName, row.authorRemoved)}　${time(row.created)}`
      ),
      el('strong', row.note)
    );
    if (row.sourceNumber && row.parentNumber !== 0)
      meta.append(el('span', `源自 V${row.sourceNumber}`, 'lineage'));
    title.append(meta);
  }
  updateHeading();
  if (tab === 'assets') {
    const inspectSlice = (item) => {
      const board = item.kind === 'board' ? item : boards.find((b) => b.key === item.board);
      if (!board) {
        modal(item.name).append(
          sliceEditor(
            row,
            item,
            async (result) => {
              close();
              await openDesign(doc.id, context.board?.id, result.id, { tab: 'assets' });
            },
            () => {}
          )
        );
        return;
      }
      return openFilePanel('layers', board.id, item.id);
    };
    if (!board) body.append(el('p', '此版本没有画板预览。', 'muted'));
    assetView(body, row, boards, perms, version, context.openSlice ? inspectSlice : null, user.id);
  }
  if (tab === 'compare') {
    prepareSelection = timeline(body, doc, row, user, project, pickRelease, reload);
    loadStorage(body, doc.id);
  }
  return () => {};
}
