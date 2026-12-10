import { api, el, time } from '../shared/ui.js';
import { signature } from '../identity/signature.js';
import { releaseChanges } from './comparison.js';
import { numberedReleaseName } from './release-name.js';

export function commitPreview(current) {
  const counts = new Map();
  let dismiss;
  function readCounts(release, parent) {
    if (!counts.has(release.id)) {
      const read = (r) => (r.id === current.id ? current : api(`/releases/${r.id}`));
      const pending = Promise.all([read(release), parent && read(parent)])
        .then(([after, before]) => {
          const result = { added: 0, changed: 0, removed: 0 };
          for (const change of releaseChanges(before, after)) result[change.status]++;
          return result;
        })
        .catch((error) => {
          counts.delete(release.id);
          throw error;
        });
      counts.set(release.id, pending);
    }
    return counts.get(release.id);
  }
  return function attach(anchor, release, parent) {
    let timer, tip;
    function hide() {
      clearTimeout(timer);
      tip?.remove();
      tip = null;
      anchor.removeAttribute('aria-describedby');
      if (dismiss === hide) dismiss = null;
    }
    function scheduleHide() {
      clearTimeout(timer);
      timer = setTimeout(hide, 160);
    }
    function position() {
      const rect = anchor.getBoundingClientRect(),
        gap = 8;
      const w = tip.offsetWidth,
        h = tip.offsetHeight;
      const right = rect.right + gap;
      tip.style.left = `${Math.max(gap, Math.min(innerWidth - w - gap, right + w <= innerWidth - gap ? right : rect.left - w - gap))}px`;
      tip.style.top = `${Math.max(gap, Math.min(rect.top, innerHeight - h - gap))}px`;
    }
    async function show() {
      if (!anchor.isConnected || anchor.closest('dialog:not([open])')) return;
      dismiss?.();
      dismiss = hide;
      tip = el('div', null, 'commit-preview');
      tip.popover = 'manual';
      tip.id = `commit-preview-${release.id}`;
      tip.setAttribute('role', 'tooltip');
      const head = el('div', null, 'commit-preview-meta');
      head.append(
        el('strong', numberedReleaseName(release)),
        el('span', signature(release.authorName, release.authorRemoved)),
        el('time', time(release.created))
      );
      const footer = el('div', '正在读取变更…', 'commit-preview-counts');
      tip.append(head, el('p', release.note || '未填写提交说明'), footer);
      tip.onpointerenter = () => clearTimeout(timer);
      tip.onpointerleave = scheduleHide;
      anchor.closest('.branch-rail,.version-graph').append(tip);
      anchor.setAttribute('aria-describedby', tip.id);
      tip.showPopover();
      position();
      try {
        if (!parent && release.parentNumber !== 0) {
          footer.textContent = '缺少可对照的底本';
          return;
        }
        const result = await readCounts(release, parent);
        if (!footer.isConnected) return;
        footer.replaceChildren();
        for (const [type, label] of Object.entries({
          added: '增加',
          changed: '修改',
          removed: '删除'
        })) {
          const stat = el('span', `${label} ${result[type]}`);
          stat.dataset.change = type;
          footer.append(stat);
        }
        position();
      } catch {
        footer.textContent = '变更统计暂不可用';
      }
    }
    function scheduleShow() {
      clearTimeout(timer);
      if (!tip) timer = setTimeout(show, 280);
    }
    anchor.addEventListener('pointerenter', scheduleShow);
    anchor.addEventListener('pointerleave', scheduleHide);
    anchor.addEventListener('focus', scheduleShow);
    anchor.addEventListener('blur', hide);
    anchor.addEventListener('pointerdown', hide);
    anchor.addEventListener('click', hide);
    anchor.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && tip) {
        e.preventDefault();
        hide();
      }
    });
  };
}
