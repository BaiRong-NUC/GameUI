export const zoomAround = (state, next, point) => ({
  scale: next,
  x: point.x - ((point.x - state.x) * next) / state.scale,
  y: point.y - ((point.y - state.y) * next) / state.scale
});
export function createCanvasView({
  viewport,
  board,
  label,
  getVersion,
  isDrawing,
  hasDraft,
  isOverview,
  onPanStart,
  reservePointer,
  getFitBounds,
  fitMargins
}) {
  const controller = new AbortController();
  const listen = (node, event, fn, opts = {}) =>
    node.addEventListener(event, fn, {
      ...(opts === true ? { capture: true } : opts),
      signal: controller.signal
    });
  let state = { x: 0, y: 0, scale: 0.6 },
    documentId = null,
    pan = null,
    space = false,
    hand = false,
    suppressClickUntil = 0;
  let autoFit = true;
  let minScale = 0.01;
  function paint() {
    const v = getVersion();
    if (!v) return;
    board.style.width = v.width * state.scale + 'px';
    board.style.height = v.height * state.scale + 'px';
    board.style.transform = `translate(${state.x}px, ${state.y}px)`;
    viewport.style.backgroundPosition = `${state.x}px ${state.y}px`;
    label.textContent = (state.scale * 100).toFixed(state.scale < 0.1 ? 1 : 0) + '%';
    board.dataset.panX = state.x;
    board.dataset.panY = state.y;
    board.dataset.scale = state.scale;
    viewport.classList.toggle('hand-mode', hand || space);
  }
  function fit() {
    const v = getVersion();
    if (!v) return;
    autoFit = true;
    const target = getFitBounds?.() ?? { x: 0, y: 0, width: v.width, height: v.height };
    const coverage = fitMargins?.() ?? { width: 0.9, height: 0.86 };
    const left = coverage.left ?? 0;
    const width = Math.max(1, viewport.clientWidth - left);
    const scale = Math.min(
      8,
      (width * coverage.width) / target.width,
      (Math.max(1, viewport.clientHeight) * coverage.height) / target.height
    );
    // A shared canvas can span more than a screen even at 1% zoom.
    minScale = getFitBounds ? Math.min(0.01, scale) : 0.01;
    state.scale = Math.max(minScale, scale);
    state.x = left + width / 2 - (target.x + target.width / 2) * state.scale;
    state.y = viewport.clientHeight / 2 - (target.y + target.height / 2) * state.scale;
    paint();
  }
  function zoom(scale, point = { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 }) {
    if (pan || hasDraft?.()) return;
    autoFit = false;
    state = zoomAround(state, Math.min(8, Math.max(minScale, scale)), point);
    paint();
  }
  function endPan() {
    pan = null;
    viewport.classList.remove('panning');
  }
  listen(
    viewport,
    'pointerdown',
    (e) => {
      // A new press starts a separate click, even immediately after a pan.
      suppressClickUntil = 0;
      if (!getVersion() || ![0, 1, 2].includes(e.button) || reservePointer?.(e)) return;
      if (e.target.closest('.pin')) return;
      if (e.button === 0 && e.target.closest('.doc-artboard') && !space) return;
      const explicitPan = hand || space || e.button === 1 || e.button === 2;
      if (e.button === 0 && isOverview?.() && !explicitPan) return;
      if (hasDraft?.()) return;
      if (!explicitPan && (isDrawing() || e.target.closest('.box'))) return;
      e.preventDefault();
      e.stopPropagation();
      onPanStart?.();
      pan = { pointer: e.pointerId, x: e.clientX, y: e.clientY, startX: state.x, startY: state.y }; // Capture after movement so a stationary double click still reaches the artboard.
    },
    true
  );
  listen(viewport, 'pointermove', (e) => {
    if (!pan || pan.pointer !== e.pointerId) return;
    if (!pan.moved) {
      if (Math.hypot(e.clientX - pan.x, e.clientY - pan.y) < 4) return;
      pan.moved = true;
      autoFit = false;
      viewport.setPointerCapture(e.pointerId);
      viewport.classList.add('panning');
    }
    suppressClickUntil = Date.now() + 300;
    e.preventDefault();
    state.x = pan.startX + e.clientX - pan.x;
    state.y = pan.startY + e.clientY - pan.y;
    paint();
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
    listen(viewport, event, endPan);
  for (const event of ['click', 'dblclick'])
    listen(
      viewport,
      event,
      (e) => {
        if (Date.now() < suppressClickUntil) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true
    );
  listen(viewport, 'contextmenu', (e) => {
    if (getVersion()) e.preventDefault();
  });
  listen(viewport, 'auxclick', (e) => {
    if (e.button === 1) e.preventDefault();
  });
  listen(
    viewport,
    'wheel',
    (e) => {
      if (!getVersion()) return;
      e.preventDefault();
      const rect = viewport.getBoundingClientRect(),
        delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport.clientHeight : 1);
      zoom(state.scale * Math.exp(-Math.max(-500, Math.min(500, delta)) * 0.0015), {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top
      });
    },
    { passive: false }
  );
  listen(window, 'keydown', (e) => {
    if (
      e.code === 'Space' &&
      !e.target.closest('input,textarea,select,button,[contenteditable=true]')
    ) {
      e.preventDefault();
      space = true;
      paint();
    }
  });
  listen(window, 'keyup', (e) => {
    if (e.code === 'Space') {
      space = false;
      paint();
    }
  });
  listen(window, 'blur', () => {
    space = false;
    endPan();
    paint();
  });
  const observer = new ResizeObserver(() => (autoFit ? fit() : paint()));
  observer.observe(viewport);
  return {
    destroy() {
      controller.abort();
      observer.disconnect();
    },
    fit,
    zoom,
    centerOn(rect) {
      autoFit = false;
      state.x = viewport.clientWidth / 2 - (rect.x + rect.width / 2) * state.scale;
      state.y = viewport.clientHeight / 2 - (rect.y + rect.height / 2) * state.scale;
      paint();
    },
    suppressContextMenu: () => Date.now() < suppressClickUntil || !!pan?.moved,
    snapshot: () => ({ ...state }),
    manualPosition: () => (autoFit ? undefined : { ...state }),
    restore(v) {
      autoFit = false;
      state = { ...v };
      paint();
    },
    getScale: () => state.scale,
    isGestureActive: () => !!pan,
    isPanning: () => hand || space || !!pan,
    setHand(value) {
      hand = value;
      paint();
    },
    setDocument(v) {
      if (!v) {
        documentId = null;
        endPan();
        return;
      }
      if (documentId !== v.id) {
        documentId = v.id;
        endPan();
        fit();
      } else paint();
    }
  };
}
