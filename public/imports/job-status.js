import { api, appUrl, el, button, close } from '../shared/ui.js';
import { reviewImportScope } from './import-scope.js';

const labels = {
  preparing: '正在准备文件',
  uploading: '正在上传',
  queued: '等待解析',
  parsing: '正在解析',
  review: '等待核对更新范围',
  done: '解析完成',
  error: '导入失败'
};

// Each transfer installs its own guard so finishing one cannot release another.
let trackUpload;
export function beginUpload(name) {
  const guard = (event) => {
    event.preventDefault();
    event.returnValue = '当前还有文件正在上传，确认离开吗？';
  };
  window.addEventListener('beforeunload', guard);
  const task = trackUpload(name);
  return {
    ...task,
    finish(error) {
      window.removeEventListener('beforeunload', guard);
      task.finish(error);
    }
  };
}

function jobCard(job, review, dismiss) {
  const card = el('section', null, 'import-job');
  const head = el('div');
  head.append(el('strong', job.name || '后台导入'));
  const error = /^request aborted$/i.test(job.error) ? '上传中断，请重新选择文件' : job.error;
  const detail = el('small', error || job.message || labels[job.phase]);
  if (job.phase === 'uploading' && Number.isFinite(job.bytesPerSecond)) {
    const rate = job.bytesPerSecond;
    const speed =
      rate >= 1e6 ? `${(rate / 1e6).toFixed(1)} MB/s` : `${Math.round(rate / 1e3)} KB/s`;
    detail.textContent += ` · ${speed}`;
  }
  if (job.phase === 'error') {
    const hide = button('×', dismiss);
    hide.setAttribute('aria-label', '收起任务');
    head.append(hide);
  } else if (job.phase === 'review') head.append(button('核对范围', review));
  else if (job.progress != null && ['uploading', 'parsing', 'done'].includes(job.phase)) {
    head.append(el('span', `${job.progress}%`));
  }
  card.append(head);
  if (job.phase === 'done' && job.result) {
    const row = el('div', null, 'import-job-result');
    const link = el('a', job.result.duplicate ? '查看已有版本' : '查看草稿');
    link.href = appUrl(`/?project=${job.pid}&doc=${job.result.doc}&version=${job.result.id}`);
    row.append(detail, link);
    card.append(row);
  } else card.append(detail);
  if (['uploading', 'parsing', 'done'].includes(job.phase)) {
    const bar = el('progress');
    bar.max = 100;
    if (job.progress != null) bar.value = job.progress;
    bar.setAttribute('aria-label', labels[job.phase]);
    card.append(bar);
  }
  return card;
}

export function watchImportJobs(onComplete) {
  const panel = el('aside', null, 'import-jobs');
  panel.setAttribute('aria-label', '后台导入');
  document.body.append(panel);
  const local = new Map(),
    origins = new Map(),
    cards = new Map();
  const prompted = new Set(),
    seen = new Map(),
    dismissed = new Set();
  let remote = [],
    active = true,
    pending = false,
    again = false,
    timer;

  function review(job) {
    const endpoint = `/import-jobs/${job.id}/review`;
    const submit = async (choice) => {
      await api(endpoint, choice);
      close();
      update();
    };
    reviewImportScope(
      job.result.review,
      job.name,
      (scope, token) => submit({ scope, token }),
      () => submit({ cancel: true })
    );
  }
  function render() {
    if (!active) return;
    const jobs = new Map(remote.map((job) => [job.id, job]));
    for (const [id, job] of local) {
      if (!jobs.has(id) || ['preparing', 'uploading'].includes(job.phase)) jobs.set(id, job);
    }
    const visible = new Set();
    for (const [id, job] of jobs) {
      if (job.phase === 'error' && dismissed.has(id)) continue;
      if (job.phase === 'done' && Date.now() - seen.get(id) > 2500) continue;
      visible.add(id);
      const signature = JSON.stringify(job);
      const previous = cards.get(id);
      if (signature === previous?.signature) continue;
      const card = jobCard(
        job,
        () => review(job),
        async () => {
          if (typeof id === 'string') await api(`/import-jobs/${id}/dismiss-error`, {});
          dismissed.add(id);
          if (local.get(id)?.phase === 'error') local.delete(id);
          render();
        }
      );
      if (previous) previous.card.replaceWith(card);
      else panel.append(card);
      cards.set(id, { signature, card });
    }
    for (const [id, entry] of cards)
      if (!visible.has(id)) {
        entry.card.remove();
        cards.delete(id);
      }
  }
  trackUpload = (name) => {
    const origin = location.href;
    let id = Symbol(name);
    const job = { name, phase: 'preparing' };
    local.set(id, job);
    render();
    return {
      bind(serverId) {
        local.delete(id);
        id = serverId;
        local.set(id, job);
        origins.set(id, origin);
      },
      report(message, progress, bytesPerSecond) {
        Object.assign(job, {
          message,
          progress,
          bytesPerSecond,
          phase: progress == null ? 'preparing' : 'uploading'
        });
        render();
      },
      finish(error) {
        Object.assign(job, {
          phase: error ? 'error' : 'queued',
          error,
          message: undefined,
          progress: undefined
        });
        render();
        update();
      }
    };
  };
  async function update() {
    if (!active) return;
    if (pending) {
      again = true;
      return;
    }
    clearTimeout(timer);
    pending = true;
    try {
      remote = await api('/import-jobs');
      if (!active) return;
      for (const job of remote) {
        if (!['preparing', 'uploading'].includes(local.get(job.id)?.phase)) local.delete(job.id);
        const samePage = origins.get(job.id) === location.href;
        if (
          job.phase === 'review' &&
          samePage &&
          !prompted.has(job.id + job.phase) &&
          !document.getElementById('dialog').open
        ) {
          prompted.add(job.id + job.phase);
          review(job);
        }
        if (job.phase === 'done' && !seen.has(job.id)) {
          seen.set(job.id, Date.now());
          onComplete(job, samePage);
          origins.delete(job.id);
        }
      }
      render();
    } catch {
      /* Retry after transient network failures. */
    } finally {
      pending = false;
      if (active && again) timer = setTimeout(update, 0);
      else if (
        active &&
        remote.some(
          (job) =>
            !['error', 'review'].includes(job.phase) && (job.phase !== 'done' || cards.has(job.id))
        )
      )
        timer = setTimeout(update, 600);
      again = false;
    }
  }
  update();
  const stop = () => {
    active = false;
    clearTimeout(timer);
    panel.remove();
  };
  stop.refresh = update;
  return stop;
}
