import { createCanvasView } from './canvas-view.js';
import { el, button, field, select, image, input, assetUrl, api, notice } from './ui.js';

export function boardView(parent, row, permissions, board, changeBoard) {
  const boards = row.items.filter((i) => i.kind === 'board');
  if (!board) return () => {};
  const grid = el('div', null, 'board-grid'),
    main = el('section', null, 'canvas-card'),
    side = el('aside', null, 'inspector'),
    bar = el('div', null, 'canvas-bar'),
    viewport = el('div', null, 'viewport'),
    surface = el('div', null, 'surface'),
    zoom = input('zoom', 'range'),
    scale = el('output'),
    picker = select(
      boards.map((b) => [b.id, b.name]),
      board.id
    );
  picker.setAttribute('aria-label', '画板');
  picker.onchange = () => changeBoard(Number(picker.value));
  zoom.setAttribute('aria-label', '缩放');
  const overlay = el('div', null, 'overlay'),
    pins = el('div', null, 'pins');
  surface.append(image(assetUrl(row.id, board.id), board.name), overlay, pins);
  viewport.append(surface);
  main.append(bar, viewport);
  grid.append(main, side);
  parent.append(grid);
  let mode = 'inspect',
    start = null,
    draft = null,
    disposed = false;
  const view = createCanvasView({
    viewport,
    board: surface,
    slider: zoom,
    label: scale,
    getVersion: () => board,
    isDrawing: () => mode === 'mark',
    isOverview: () => true,
    hasDraft: () => !!start
  });
  const fit = button('适配', () => view.fit()),
    hand = button('平移', () => setMode(mode === 'pan' ? 'inspect' : 'pan')),
    mark = button('标注', () => setMode(mode === 'mark' ? 'inspect' : 'mark'));
  function setMode(v) {
    mode = v;
    view.setHand(v === 'pan');
    hand.classList.toggle('active', v === 'pan');
    mark.classList.toggle('active', v === 'mark');
    viewport.classList.toggle('marking', v === 'mark');
  }
  const controls = el('div', null, 'controls');
  controls.append(hand);
  if (permissions.includes('comment')) controls.append(mark);
  controls.append(fit, zoom, scale);
  bar.append(picker, controls);
  zoom.oninput = () => view.zoom(Number(zoom.value) / 100);
  view.setDocument(board);
  const slices = row.items.filter((i) => i.kind === 'slice' && i.board === board.key);
  const layers = [...slices.map((i) => ({ ...i, type: 'slice' })), ...board.layers];
  const selected = select([
    ['', '选择图层或点击画面'],
    ...layers.map((l, i) => [
      i,
      (l.type === 'text' ? '文字 · ' : l.type === 'slice' ? '切图 · ' : '图层 · ') +
        (l.text || l.name).slice(0, 55)
    ])
  ]);
  selected.setAttribute('aria-label', '选择图层');
  const props = el('dl', null, 'props'),
    commentList = el('div', null, 'comments'),
    editor = el('div');
  side.append(
    el('h3', '画板检查'),
    el('p', `${board.name} · ${board.width} × ${board.height} px`, 'muted'),
    selected,
    props,
    el('h3', '标注评论'),
    editor,
    commentList
  );
  function position(node, r) {
    for (const [key, v] of Object.entries({
      left: r.x / board.width,
      top: r.y / board.height,
      width: r.width / board.width,
      height: r.height / board.height
    }))
      node.style[key] = v * 100 + '%';
  }
  function inspect() {
    props.replaceChildren();
    overlay.replaceChildren();
    if (selected.value === '') return;
    const l = layers[Number(selected.value)],
      box = el('i', null, 'layer-box');
    position(box, l);
    overlay.append(box);
    const details = [
      ['名称', l.text || l.name],
      ['位置', `X ${l.x}   Y ${l.y}`],
      ['尺寸', `${l.width} × ${l.height} px`]
    ];
    if (l.type === 'text')
      details.push(['字体', l.font || '未提供'], ['字号', `${l.fontSize} px`], ['颜色', l.color]);
    if (l.path) details.push(['路径', l.path]);
    for (const [key, value] of details) props.append(el('dt', key), el('dd', value));
  }
  selected.onchange = inspect;
  function point(e) {
    const rect = surface.getBoundingClientRect();
    const clamp = (n, max) => Math.max(0, Math.min(max, Math.round(n)));
    return {
      x: clamp(((e.clientX - rect.left) * board.width) / rect.width, board.width),
      y: clamp(((e.clientY - rect.top) * board.height) / rect.height, board.height)
    };
  }
  function rect(a, b) {
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y)
    };
  }
  surface.onpointerdown = (e) => {
    if (mode !== 'mark' || e.button !== 0 || view.isPanning()) return;
    start = point(e);
    draft = el('i', null, 'layer-box annotation');
    overlay.replaceChildren(draft);
    surface.setPointerCapture(e.pointerId);
  };
  surface.onpointermove = (e) => {
    if (start) position(draft, rect(start, point(e)));
  };
  surface.onpointercancel = () => {
    start = null;
    overlay.replaceChildren();
  };
  surface.onpointerup = (e) => {
    if (!start) return;
    const r = rect(start, point(e));
    start = null;
    position(draft, r);
    editor.replaceChildren();
    const form = el('form'),
      body = el('textarea');
    body.required = true;
    body.maxLength = 1500;
    body.placeholder = '写下这处标注的说明';
    const save = el('button', '保存标注', 'primary');
    form.append(field(`标注位置 ${r.x}, ${r.y} · ${r.width} × ${r.height}`, body), save);
    editor.append(form);
    body.focus();
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      save.disabled = true;
      try {
        await api(`/releases/${row.id}/comments`, {
          board: board.id,
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
          body: body.value
        });
        editor.replaceChildren();
        overlay.replaceChildren();
        setMode('inspect');
        await refresh();
      } catch (e) {
        notice(e.message);
      } finally {
        save.disabled = false;
      }
    };
  };
  surface.onclick = (e) => {
    if (mode !== 'inspect' || view.isPanning() || view.suppressContextMenu()) return;
    const p = point(e);
    const hit = layers
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => p.x >= l.x && p.y >= l.y && p.x < l.x + l.width && p.y < l.y + l.height)
      .sort((a, b) => a.l.width * a.l.height - b.l.width * b.l.height)[0];
    selected.value = hit ? String(hit.i) : '';
    inspect();
  };
  async function refresh() {
    const all = await api(`/releases/${row.id}/comments`);
    if (disposed) return;
    const comments = all.filter((c) => c.board === board.id);
    pins.replaceChildren();
    commentList.replaceChildren();
    if (!comments.length)
      commentList.append(
        el(
          'p',
          permissions.includes('comment')
            ? '选择「标注」后，点击或拖框写下评论。'
            : '此画板暂无标注。',
          'muted'
        )
      );
    comments.forEach((c, i) => {
      const pin = el('span', String(i + 1), 'pin');
      pin.style.left = (c.x / board.width) * 100 + '%';
      pin.style.top = (c.y / board.height) * 100 + '%';
      pins.append(pin);
      const line = button(`${i + 1}  ${c.author} · ${c.body}`, () => {
        const box = el('i', null, 'layer-box annotation');
        position(box, { ...c, width: c.w, height: c.h });
        overlay.replaceChildren(box);
      });
      commentList.append(line);
    });
  }
  refresh().catch((e) => notice(e.message));
  return () => {
    disposed = true;
    view.destroy();
  };
}
