// These describe the source artwork. Photoshop always exports pixels at the source resolution.
const platforms = {
  web: {
    label: 'Web',
    factors: [
      { value: 1, label: '@1x', widths: '320、768、1024、1920' },
      { value: 2, label: '@2x', widths: '2560、2880' }
    ]
  },
  ios: {
    label: 'iOS',
    factors: [
      { value: 1, label: '@1x', widths: '375、414、768、1024' },
      { value: 2, label: '@2x', widths: '640、750、1536' },
      { value: 3, label: '@3x', widths: '1242、1125' }
    ]
  },
  android: {
    label: 'Android',
    factors: [
      { value: 1, label: 'mdpi', widths: '320、360' },
      { value: 1.5, label: 'hdpi', widths: '480' },
      { value: 2, label: 'xhdpi', widths: '720' },
      { value: 3, label: 'xxhdpi', widths: '1080' },
      { value: 4, label: 'xxxhdpi', widths: '1440' }
    ]
  }
};

function resolveUploadBoards(doc, { documentId, boardIds }) {
  if (!doc || doc.id !== documentId) throw Error('当前设计稿已切换，请重新选择画板。');
  const wanted = new Set(boardIds);
  const boards = Array.from(doc.artboards).filter((board) => wanted.has(board.id));
  if (!boards.length || boards.length !== boardIds.length)
    throw Error('所选画板已变化，请刷新画板后再上传。');
  return boards;
}

function boardScrollbar(list, bar) {
  // PS 2023 缺少 ResizeObserver，早期版本也无法捕获拖动指针。保留原生滚动条。
  if (typeof ResizeObserver !== 'function' || typeof bar.setPointerCapture !== 'function') return;
  list.classList.add('custom-scroll');
  const thumb = bar.firstElementChild;
  let grabbedAt;
  function sync() {
    const view = list.clientHeight,
      range = list.scrollHeight - view;
    if (view <= 0 || range <= 0) {
      bar.style.display = 'none';
      return;
    }
    bar.style.display = 'block';
    const track = Math.max(0, view - 10);
    const size = Math.min(track, Math.max(20, (track * view) / list.scrollHeight));
    thumb.style.height = `${size}px`;
    thumb.style.top = `${Math.min(1, list.scrollTop / range) * (track - size)}px`;
    bar.setAttribute('aria-valuemax', String(range));
    bar.setAttribute('aria-valuenow', String(Math.min(range, Math.round(list.scrollTop))));
  }
  function drag(event) {
    if (grabbedAt === undefined) return;
    const travel = bar.clientHeight - thumb.offsetHeight;
    if (travel <= 0) return;
    const position = event.clientY - bar.getBoundingClientRect().top - grabbedAt;
    list.scrollTop =
      Math.max(0, Math.min(1, position / travel)) * (list.scrollHeight - list.clientHeight);
    sync();
  }
  bar.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    grabbedAt =
      event.target === thumb
        ? event.clientY - thumb.getBoundingClientRect().top
        : thumb.offsetHeight / 2;
    bar.setPointerCapture(event.pointerId);
    drag(event);
  });
  bar.addEventListener('pointermove', drag);
  const endDrag = () => {
    grabbedAt = undefined;
  };
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
    bar.addEventListener(name, endDrag);
  bar.addEventListener('keydown', (event) => {
    const view = list.clientHeight;
    const steps = {
      ArrowUp: -30,
      ArrowDown: 30,
      PageUp: -view,
      PageDown: view,
      Home: -list.scrollHeight,
      End: list.scrollHeight
    };
    if (steps[event.key] === undefined) return;
    event.preventDefault();
    list.scrollTop += steps[event.key];
    sync();
  });
  list.addEventListener('scroll', sync);
  const observer = new ResizeObserver(sync);
  observer.observe(list);
  return { sync, disconnect: () => observer.disconnect() };
}

function installUploadOptions({ app, action, canUpload, onUpload }) {
  const el = (id) => document.getElementById(id);
  const list = el('board-list'),
    items = el('board-items'),
    menu = el('scale-menu'),
    upload = el('board-upload');
  const preferences = new Map();
  const scrollbar = boardScrollbar(list, el('board-scrollbar'));
  let documentId,
    revision,
    previousLayers,
    boards = new Map(),
    psIds = [],
    manual,
    scope = 'all';
  let scale = { platform: 'web', factor: 1 },
    openMenu,
    sending = false;

  function button(label, className, activate, role) {
    const node = document.createElement('div');
    node.className = className;
    node.setAttribute('role', role);
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', label);
    node.onclick = activate;
    node.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        node.click();
      }
    };
    return node;
  }
  function closeMenu() {
    if (openMenu) el(openMenu).setAttribute('aria-expanded', 'false');
    openMenu = null;
    menu.style.display = 'none';
  }
  function updateScale() {
    const platform = platforms[scale.platform];
    el('platform-label').textContent = platform.label;
    el('factor-label').textContent = platform.factors.find((f) => f.value === scale.factor).label;
  }
  function showMenu(key) {
    const wasOpen = openMenu === key;
    closeMenu();
    if (wasOpen) return;
    openMenu = key;
    el(key).setAttribute('aria-expanded', 'true');
    menu.classList.toggle('platform-menu', key === 'platform');
    while (menu.firstChild) menu.removeChild(menu.firstChild);
    const options =
      key === 'platform'
        ? Object.entries(platforms).map(([value, p]) => ({ value, label: p.label }))
        : platforms[scale.platform].factors;
    for (const { value, label, widths } of options) {
      const option = button(
        label,
        'scale-option',
        () => {
          scale[key] = value;
          if (!platforms[scale.platform].factors.some((f) => f.value === scale.factor))
            scale.factor = 1;
          preferences.set(documentId, { ...scale });
          updateScale();
          closeMenu();
          el(key).focus();
        },
        'button'
      );
      const name = document.createElement('span');
      name.textContent = label;
      option.appendChild(name);
      if (widths) {
        const hint = document.createElement('span');
        hint.className = 'scale-widths';
        hint.textContent = `${widths} px 宽`;
        option.appendChild(hint);
      }
      option.classList.toggle('picked', value === scale[key]);
      option.setAttribute('aria-pressed', String(value === scale[key]));
      menu.appendChild(option);
    }
    menu.style.display = 'block';
  }
  el('platform').onclick = () => showMenu('platform');
  el('factor').onclick = () => showMenu('factor');
  document.addEventListener(
    'click',
    (event) => {
      if (openMenu && !el(openMenu).contains(event.target) && !menu.contains(event.target))
        closeMenu();
    },
    true
  );
  document.addEventListener('keydown', (event) => {
    if (openMenu && event.key === 'Escape') {
      el(openMenu).focus();
      closeMenu();
    }
  });

  const selected = () => (scope === 'all' ? [...boards.keys()] : [...(manual ?? psIds)]);
  function updateControls() {
    upload.disabled = sending || !canUpload() || !selected().length;
    upload.setAttribute('aria-disabled', String(!!upload.disabled));
  }
  function render() {
    const picked = new Set(selected());
    const nameCounts = new Map();
    for (const name of boards.values()) nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
    const scroll = list.scrollTop;
    while (items.firstChild) items.removeChild(items.firstChild);
    for (const [id, name] of boards) {
      if (scope === 'selected' && manual === undefined && !picked.has(id)) continue;
      const row = button(
        name,
        'board-option',
        () => {
          if (sending) return;
          if (!manual) manual = new Set(scope === 'all' ? [] : psIds);
          if (manual.has(id)) manual.delete(id);
          else manual.add(id);
          scope = 'selected';
          render();
        },
        'checkbox'
      );
      row.setAttribute('aria-checked', String(picked.has(id)));
      row.classList.toggle(
        'picked',
        scope === 'selected' && manual !== undefined && picked.has(id)
      );
      const icon = document.createElement('img');
      icon.setAttribute('src', 'icons/board.png');
      icon.setAttribute('alt', '');
      const title = document.createElement('span');
      title.textContent = nameCounts.get(name) > 1 ? `${name} · #${id}` : name;
      row.title = id == null ? name : `${name} · PS 图层 #${id}`;
      row.appendChild(icon);
      row.appendChild(title);
      items.appendChild(row);
    }
    if (!boards.size) items.textContent = '请先打开设计稿';
    list.scrollTop = scroll;
    // UXP updates scrollHeight after it lays out the newly inserted rows.
    if (scrollbar) setTimeout(scrollbar.sync, 32);
    el('scope-all').setAttribute('aria-checked', String(scope === 'all'));
    el('scope-selected').setAttribute('aria-checked', String(scope === 'selected'));
    el('all-count').textContent = scope === 'all' ? ` (${boards.size})` : '';
    el('selected-count').textContent = scope === 'selected' ? ` (${picked.size})` : '';
    updateControls();
  }
  function refresh(force = false) {
    updateControls();
    if (
      sending ||
      document.hidden ||
      el('delivery').style.display === 'none' ||
      el('upload-view').style.display === 'none'
    )
      return;
    const doc = app.documents.length ? app.activeDocument : null;
    let history;
    try {
      history = doc?.activeHistoryState?.id;
    } catch {
      /* Documents may have no history. */
    }
    const switched = documentId !== doc?.id;
    const edited = history !== revision;
    let changed = false;
    if (force || switched || history === undefined || history !== revision) {
      const next = new Map(Array.from(doc?.artboards || [], (b) => [b.id, b.name]));
      if (doc && !next.size) next.set(null, `整个文档 · ${doc.name}`);
      changed = JSON.stringify([...next]) !== JSON.stringify([...boards]);
      boards = next;
      revision = history;
      if (manual) manual = new Set([...manual].filter((id) => boards.has(id)));
    }
    const layers = Array.from(doc?.activeLayers || []);
    const layerKey = JSON.stringify(layers.map((l) => l.id));
    const layersChanged = previousLayers !== layerKey;
    if (!force && !switched && !changed && !edited && !layersChanged) return;
    previousLayers = layerKey;
    // PS can include every descendant of a selected board. Resolve shared parents once.
    const owners = new Map([...boards.keys()].map((id) => [id, id]));
    function boardOf(layer) {
      if (!layer || layer === doc || layer.typename === 'Document') return undefined;
      if (!owners.has(layer.id)) owners.set(layer.id, boardOf(layer.parent));
      return owners.get(layer.id);
    }
    const active = boards.has(null) ? new Set([null]) : new Set(layers.map(boardOf));
    const nextIds = [...boards.keys()].filter((id) => active.has(id));
    const selectionChanged = JSON.stringify(psIds) !== JSON.stringify(nextIds);
    psIds = nextIds;
    if (switched) {
      documentId = doc?.id;
      scale = { ...(preferences.get(documentId) || { platform: 'web', factor: 1 }) };
      scope = psIds.length && !boards.has(null) ? 'selected' : 'all';
      updateScale();
      closeMenu();
    }
    const clearManual = manual !== undefined && layersChanged;
    if (switched || selectionChanged || clearManual) manual = undefined;
    if (force || switched || selectionChanged || clearManual || changed || !items.firstChild)
      render();
  }
  for (const value of ['all', 'selected'])
    el(`scope-${value}`).onclick = () => {
      refresh(true);
      scope = value;
      manual = undefined;
      render();
    };
  upload.onclick = async () => {
    if (sending || !canUpload() || upload.disabled) return;
    const expected = documentId,
      picked = selected();
    try {
      refresh(true);
      if (documentId !== expected || JSON.stringify(picked) !== JSON.stringify(selected()))
        throw Error('文档或所选画板已变化，请核对画板后再上传。');
      if (!picked.length) return;
      sending = true;
      updateControls();
      const canvas = boards.has(null);
      await onUpload({
        scope: canvas ? 'full' : 'selected',
        documentId,
        boardIds: canvas ? [] : picked,
        ...(scope === 'all' && { completeInventory: true }),
        markedOnly: true,
        designScale: { ...scale }
      });
    } catch (error) {
      el('status').textContent = error.message;
    } finally {
      sending = false;
      refresh(true);
    }
  };
  refresh(true);
  // Select notifications also fire for adding/removing layers without a history change.
  const events = ['select', 'selectNoLayers', 'selectAllLayers', 'open', 'close'];
  let pending;
  function schedule() {
    if (pending !== undefined) return;
    pending = setTimeout(() => {
      pending = undefined;
      refresh();
    }, 0);
  }
  action?.addNotificationListener(events, schedule);
  document.addEventListener('visibilitychange', schedule);
  // Photoshop suppresses notifications from non-interactive modal actions.
  const timer = setInterval(refresh, 120);
  return () => {
    clearInterval(timer);
    clearTimeout(pending);
    action?.removeNotificationListener(events, schedule);
    document.removeEventListener('visibilitychange', schedule);
    scrollbar?.disconnect();
  };
}

module.exports = { installUploadOptions, resolveUploadBoards };
