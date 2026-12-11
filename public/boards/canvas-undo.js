import { api, apiUrl } from '../shared/ui.js';

export const boardHistories = new Map();
const storageKey = `gameui.canvasUndo:${apiUrl('')}`;
let canvas,
  lease,
  ready,
  paused = false;
function readReloadState() {
  try {
    const stored = sessionStorage.getItem(storageKey);
    sessionStorage.removeItem(storageKey);
    if (performance.getEntriesByType('navigation')[0]?.type === 'reload') return JSON.parse(stored);
  } catch {
    /* Reload can still open a fresh canvas if storage is unavailable. */
  }
}
let reloadState = readReloadState();

export function rememberCanvasAction(history, entry) {
  history.push(entry);
  if (!entry.undoToken && history.length > 100) {
    // Layout history is bounded. Deletions stay undoable for the entire canvas visit.
    const positions = history.filter((e) => !e.undoToken);
    if (positions.length > 100) history.splice(history.indexOf(positions[0]), 1);
  }
}

export function ownsDeletionPage(page) {
  return lease?.id === page.id && lease.generation === page.generation;
}

function send(entry, action, keepalive = false) {
  const route = `/projects/${entry.pid}/canvas-undo`;
  const data = { page: { id: entry.id, generation: entry.generation }, action };
  if (!keepalive) return api(route, data);
  return fetch(apiUrl(route), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    keepalive: true
  });
}

function clearLease(entry) {
  if (entry !== lease) return;
  lease = ready = null;
  // Keep layout undo entries and existing array references held by the canvas.
  for (const history of boardHistories.values()) {
    for (let i = history.length - 1; i >= 0; i--) if (history[i].undoToken) history.splice(i, 1);
  }
  window.dispatchEvent(new Event('canvas-undo-ended'));
}

export function leaveCanvas() {
  const entry = lease;
  canvas = null;
  if (!entry) return;
  clearLease(entry);
  return send(entry, 'leave', true).catch(() => {});
}

function resume(entry) {
  const pending = send(entry, 'resume').catch((error) => {
    if (lease === entry) {
      ready = null;
      if (error.status === 409 || error.status === 401) clearLease(entry);
    }
    throw error;
  });
  ready = pending;
  // A failed reconnect can be retried on focus or the heartbeat.
  pending.catch(() => {});
}

export function enterCanvas(uid, pid) {
  if (canvas?.uid === uid && canvas.pid === pid) return;
  leaveCanvas();
  if (pid) canvas = { uid, pid };
  const stored = reloadState;
  reloadState = null;
  if (!pid || stored?.entry?.uid !== uid || stored.entry.pid !== pid) return;
  for (const [key, history] of stored.histories) boardHistories.set(key, history);
  lease = { ...stored.entry, generation: stored.entry.generation + 1 };
  resume(lease);
}

export async function deletionPage(pid) {
  if (pid !== canvas?.pid) throw Error('请返回项目画布后重试');
  if (!lease) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('');
    const entry = (lease = { ...canvas, id, generation: 1 });
    ready = send(entry, 'open').catch((error) => {
      clearLease(entry);
      throw error;
    });
  } else if (!ready) resume(lease);
  const entry = lease;
  await ready;
  if (lease !== entry || paused) throw Error('画布会话已结束');
  return { id: entry.id, generation: entry.generation };
}

async function heartbeat() {
  const entry = lease;
  if (!entry || paused) return;
  if (!ready) resume(entry);
  try {
    await ready;
    if (lease === entry && !paused) await send(entry, 'heartbeat');
  } catch (error) {
    if (!paused && (error.status === 409 || error.status === 401)) clearLease(entry);
  }
}
setInterval(heartbeat, 30_000);
window.addEventListener('focus', heartbeat);
window.addEventListener('pagehide', () => {
  if (!lease) return;
  paused = true;
  try {
    const histories = [...boardHistories].map(([key, history]) => [
      key,
      history.filter((e) => e.undoToken)
    ]);
    sessionStorage.setItem(storageKey, JSON.stringify({ entry: lease, histories }));
  } catch {
    /* The server deadline still applies when browser storage is unavailable. */
  }
  send(lease, 'pause', true).catch(() => {});
});
window.addEventListener('pageshow', (event) => {
  if (!event.persisted || !paused || !lease) return;
  // Back from another website is a new canvas visit. Only reload resumes the old visit.
  paused = false;
  const previous = canvas;
  leaveCanvas();
  canvas = previous;
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    /* Storage may be disabled. */
  }
});
