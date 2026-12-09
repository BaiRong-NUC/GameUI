import { api, appUrl, el, button, modal, close } from '../shared/ui.js';

import { reviewImportScope } from './import-scope.js';

let refresh = () => {};
const origins = new Map();
export const rememberJob = (id) => origins.set(id, location.href);
export const refreshJobs = () => refresh();

export function watchImportJobs(onComplete) {
  const panel = el('aside', null, 'import-jobs');
  panel.setAttribute('aria-label', '后台导入');
  document.body.append(panel);
  const prompted = new Set();
  const seen = new Map(),
    dismissed = new Set();
  const labels = {
    waiting: '等待文件上传',
    review: '等待核对更新范围',
    uploading: '正在上传',
    queued: '等待解析',
    parsing: '正在解析',
    done: '解析完成',
    error: '导入失败'
  };
  let active = true,
    pending = false,
    timer;
  async function update() {
    if (!active || pending) return;
    clearTimeout(timer);
    pending = true;
    let busy = false;
    try {
      const jobs = await api('/import-jobs');
      if (!active) return;
      panel.replaceChildren();
      for (const job of jobs) {
        if (dismissed.has(job.id)) continue;
        const samePage = origins.get(job.id) === location.href;
        const showReview = () => {
          const endpoint = `/import-jobs/${job.id}/review`;
          reviewImportScope(
            job.result.review,
            job.name,
            async (scope, token) => {
              await api(endpoint, { scope, token });
              close();
              refreshJobs();
            },
            async () => {
              await api(endpoint, { cancel: true });
              close();
              refreshJobs();
            }
          );
        };
        if (
          (job.phase === 'review' || job.phase === 'error') &&
          samePage &&
          !prompted.has(job.id + job.phase) &&
          !document.getElementById('dialog').open
        ) {
          prompted.add(job.id + job.phase);
          if (job.phase === 'review') showReview();
          else modal('导入失败').append(el('p', job.error, 'error'));
        }
        if (job.phase === 'done') {
          if (!seen.has(job.id)) {
            seen.set(job.id, Date.now());
            onComplete(job, origins.get(job.id) === location.href);
            origins.delete(job.id);
          }
          if (Date.now() - seen.get(job.id) > 2500) continue;
        }
        busy = true;
        const card = el('section', null, 'import-job');
        const head = el('div');
        head.append(el('strong', job.name || '后台导入'));
        const detail = el('small', job.error || labels[job.phase]);
        if (job.phase === 'error' || job.phase === 'waiting') {
          const hide = button('×', () => {
            dismissed.add(job.id);
            update();
          });
          hide.setAttribute('aria-label', '收起任务');
          head.append(hide);
        } else if (job.phase === 'review') head.append(button('核对范围', showReview));
        else if (job.phase !== 'queued') head.append(el('span', `${job.progress}%`));
        card.append(head, detail);
        if (['uploading', 'parsing', 'done'].includes(job.phase)) {
          const bar = el('progress');
          bar.max = 100;
          bar.value = job.progress;
          bar.setAttribute('aria-label', labels[job.phase]);
          card.append(bar);
        }
        if (job.phase === 'done' && job.result) {
          const link = el('a', job.result.duplicate ? '查看已有版本' : '查看草稿');
          link.href = appUrl(`/?project=${job.pid}&doc=${job.result.doc}&version=${job.result.id}`);
          card.append(link);
        }
        panel.append(card);
      }
    } catch {
      /* Retry after transient network failures. */
    } finally {
      pending = false;
      if (active) timer = setTimeout(update, busy ? 600 : 5000);
    }
  }
  refresh = update;
  update();
  return () => {
    active = false;
    clearTimeout(timer);
    panel.remove();
    refresh = () => {};
  };
}
