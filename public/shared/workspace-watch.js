// Shared by the web app and the CommonJS Photoshop package. Each request waits for a commit.
function watchWorkspace(read, apply, fallback) {
  let previous,
    stopped = false,
    timer,
    retry = 1000;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  async function listen() {
    let delay = 0;
    try {
      const next = await read(previous?.cursor || '', controller?.signal);
      if (stopped) return;
      if (!next?.cursor) throw Error('工作台缺少同步版本');
      if (next.cursor !== previous?.cursor) await apply(next, previous);
      previous = next;
      retry = 1000;
    } catch (error) {
      if (stopped) return;
      if (error.status === 403 || error.status === 404) {
        // Older workbenches can still reconcile on return and at a slower interval.
        delay = 30000;
        await fallback?.(error);
      } else {
        delay = retry;
        retry = Math.min(30000, retry * 2);
        if (error.status === 401) await fallback?.(error);
      }
    } finally {
      if (!stopped) timer = setTimeout(attempt, delay);
    }
  }
  // A fallback request can fail on the same disconnected network as the watch.
  function attempt() {
    void listen().catch(() => {});
  }
  attempt();
  return () => {
    stopped = true;
    clearTimeout(timer);
    controller?.abort();
  };
}
if (typeof module !== 'undefined') module.exports = watchWorkspace;
else globalThis.watchGameUIWorkspace = watchWorkspace;
