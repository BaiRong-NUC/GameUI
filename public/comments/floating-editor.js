import { api, button, close, el, handle, modal } from '../shared/ui.js';
import { memberMentions } from './member-mentions.js';

export function floatingCommentEditor({
  viewport,
  surface,
  board,
  endpoint,
  members,
  position,
  enabled,
  done
}) {
  const form = el('form', null, 'review-composer floating-comment-editor');
  const title = el('strong');
  const text = el('textarea');
  text.maxLength = 1500;
  text.required = true;
  text.placeholder = '写下评论，@ 团队成员';
  text.setAttribute('aria-label', '评论内容');
  const cancel = button('取消', () => discard(() => done(false)));
  const send = el('button', '确认', 'comment-submit');
  send.type = 'submit';
  send.setAttribute('aria-label', '发送评论');
  const actions = el('div', null, 'comment-editor-actions');
  actions.append(cancel, send);
  form.append(title, text, memberMentions(text, members, 'comment-mention-list'), actions);
  form.hidden = true;
  viewport.append(form);
  const mark = el('i', null, 'comment-draft');
  for (const edge of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const grip = el('i', null, 'comment-grip');
    grip.dataset.edge = edge;
    grip.style.left = edge.includes('w') ? '0%' : edge.includes('e') ? '100%' : '50%';
    grip.style.top = edge.includes('n') ? '0%' : edge.includes('s') ? '100%' : '50%';
    grip.style.cursor = edge + '-resize';
    mark.append(grip);
  }
  let drag,
    draft,
    saving = false;
  const clamp = (n, max) => Math.max(0, Math.min(n, max));

  function coordinates(e) {
    const r = surface.getBoundingClientRect();
    return {
      x: clamp(Math.floor(((e.clientX - r.left) / r.width) * board.width), board.width),
      y: clamp(Math.floor(((e.clientY - r.top) / r.height) * board.height), board.height)
    };
  }
  function draw() {
    position(mark, { ...draft, width: draft.w, height: draft.h });
    mark.classList.toggle('point', !draft.w);
    place();
  }
  function updateRect(e) {
    const end = coordinates(e);
    if (drag.edge) {
      const { edge, original: r } = drag;
      const right = r.x + r.w,
        bottom = r.y + r.h;
      const x = edge.includes('w') ? Math.min(right - 1, end.x) : r.x;
      const y = edge.includes('n') ? Math.min(bottom - 1, end.y) : r.y;
      const w = (edge.includes('e') ? Math.max(x + 1, end.x) : right) - x;
      const h = (edge.includes('s') ? Math.max(y + 1, end.y) : bottom) - y;
      draft = { x, y, w, h };
      draw();
      return;
    }
    draft = regionAt(e);
    draw();
  }
  function regionAt(e) {
    const start = drag.point,
      end = coordinates(e);
    if (
      Math.hypot(e.clientX - drag.clientX, e.clientY - drag.clientY) < 4 ||
      start.x === end.x ||
      start.y === end.y
    )
      return { ...start, w: 0, h: 0 };
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      w: Math.abs(start.x - end.x),
      h: Math.abs(start.y - end.y)
    };
  }
  function compose(region) {
    draft = region;
    surface.append(mark);
    title.textContent = draft.w ? '区域评论' : '点评论';
    form.hidden = false;
    send.disabled = !text.value.trim();
    draw();
    text.focus({ preventScroll: true });
  }
  function place() {
    if (form.hidden || !draft) return;
    const v = viewport.getBoundingClientRect(),
      r = mark.getBoundingClientRect();
    const gap = 8;
    const right = r.right - v.left + gap,
      left = r.left - v.left - form.offsetWidth - gap;
    const below = r.bottom - v.top + gap,
      above = r.top - v.top - form.offsetHeight - gap;
    let x = right,
      y = r.top - v.top;
    if (right + form.offsetWidth > viewport.clientWidth - gap) {
      if (left >= gap) x = left;
      else {
        x = r.left - v.left;
        y = below + form.offsetHeight <= viewport.clientHeight - gap ? below : above;
      }
    }
    form.style.left = `${gap + clamp(x - gap, viewport.clientWidth - form.offsetWidth - gap * 2)}px`;
    form.style.top = `${gap + clamp(y - gap, viewport.clientHeight - form.offsetHeight - gap * 2)}px`;
  }
  const resize = new ResizeObserver(place);
  resize.observe(viewport);
  resize.observe(form);
  const pan = new MutationObserver(place);
  pan.observe(surface, { attributes: true, attributeFilter: ['style'] });

  function reset() {
    if (drag && surface.hasPointerCapture(drag.id)) surface.releasePointerCapture(drag.id);
    drag = draft = null;
    text.value = '';
    mark.remove();
    form.hidden = true;
  }
  function discard(proceed) {
    if (saving) return false;
    if (!draft || !text.value.trim()) {
      reset();
      return proceed();
    }
    const body = modal('放弃这条评论？');
    const dialog = body.closest('dialog');
    const content = el('div', null, 'comment-action-dialog');
    const actions = el('div', null, 'comment-dialog-actions');
    let accepted = false;
    const keep = button('继续编辑', close);
    actions.append(
      keep,
      button(
        '放弃草稿',
        () => {
          accepted = true;
          close();
        },
        'comment-delete'
      )
    );
    content.append(el('p', '放弃后，已输入的文字和标注区域将被清除。'), actions);
    body.append(content);
    keep.focus();
    dialog.addEventListener(
      'close',
      handle(() => {
        if (!form.isConnected) return;
        if (!accepted) return text.focus({ preventScroll: true });
        reset();
        return proceed();
      }),
      { once: true }
    );
    return false;
  }
  surface.addEventListener('pointerdown', (e) => {
    if (
      e.button !== 0 ||
      !e.isPrimary ||
      !enabled() ||
      e.target.closest('.pin, .review-board-name') ||
      drag
    )
      return;
    const grip = e.target.closest('.comment-grip');
    if (grip && draft && !saving) {
      e.preventDefault();
      drag = { id: e.pointerId, edge: grip.dataset.edge, original: draft };
      surface.setPointerCapture(e.pointerId);
      return;
    }
    if (saving) return;
    const replacing = !!(draft && text.value.trim());
    if (!replacing) reset();
    e.preventDefault();
    drag = {
      replacing,
      id: e.pointerId,
      point: coordinates(e),
      clientX: e.clientX,
      clientY: e.clientY
    };
    surface.setPointerCapture(e.pointerId);
    if (!replacing) {
      surface.append(mark);
      updateRect(e);
    }
  });
  surface.addEventListener('pointermove', (e) => {
    if (drag?.id === e.pointerId && !drag.replacing) updateRect(e);
  });
  surface.addEventListener('pointerup', (e) => {
    if (drag?.id !== e.pointerId) return;
    if (drag.replacing) {
      const region = regionAt(e);
      drag = null;
      discard(() => compose(region));
    } else {
      updateRect(e);
      drag = null;
      compose(draft);
    }
  });
  for (const event of ['pointercancel', 'lostpointercapture'])
    surface.addEventListener(event, (e) => {
      if (drag?.id !== e.pointerId) return;
      if (drag.replacing) {
        drag = null;
        return;
      }
      if (drag.edge) {
        draft = drag.original;
        drag = null;
        draw();
      } else reset();
    });
  text.oninput = () => {
    send.disabled = !text.value.trim();
  };
  form.addEventListener('wheel', (e) => e.stopPropagation());
  form.onkeydown = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    discard(() => done(false));
  };
  form.onsubmit = handle(async (e) => {
    e.preventDefault();
    if (saving || !draft || !text.value.trim()) return;
    saving = text.readOnly = send.disabled = cancel.disabled = true;
    try {
      await api(endpoint, {
        ...(board.partial ? { boardKey: board.key } : { board: board.id }),
        ...draft,
        body: text.value.trim()
      });
      reset();
      saving = false;
      if (form.isConnected) await done(true);
    } finally {
      saving = text.readOnly = cancel.disabled = false;
      send.disabled = !text.value.trim();
    }
  });
  return {
    discard,
    destroy() {
      resize.disconnect();
      pan.disconnect();
    }
  };
}
