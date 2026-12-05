import { api, button, el } from './ui.js';

export function boardComments({ release, board, canComment, list, pins, selectComment }) {
  const endpoint = `/releases/${release}/comments`;
  const pending = new Set();
  const failures = new Map();
  const deleted = new Set();
  let comments = [],
    generation = 0,
    highlight;

  async function remove(c, number, trigger) {
    if (
      pending.has(c.id) ||
      !window.confirm(`删除第 ${number} 条标注评论？\n${c.author} · ${c.body}`)
    )
      return;
    pending.add(c.id);
    failures.delete(c.id);
    trigger.closest('.comment-row').querySelector('.error')?.remove();
    trigger.disabled = true;
    trigger.textContent = '删除中…';
    trigger.setAttribute('aria-label', `正在删除第 ${number} 条评论`);
    try {
      await api(`${endpoint}/${c.id}`, null, 'DELETE');
      deleted.add(c.id);
      if (!list.isConnected) return;
      const index = comments.findIndex((item) => item.id === c.id);
      comments = comments.filter((item) => item.id !== c.id);
      if (highlight?.id === c.id) highlight.box.remove();
      const restoreFocus =
        document.activeElement === document.body || document.activeElement === trigger;
      render();
      if (restoreFocus) {
        const targets = list.querySelectorAll('.comment-preview');
        (targets[index] || targets[index - 1] || list).focus();
      }
    } catch (error) {
      if (list.isConnected) {
        failures.set(c.id, `删除失败。${error.message}`);
        pending.delete(c.id);
        render();
        list.querySelector(`[data-comment-id="${c.id}"] .danger-action`)?.focus();
      }
    } finally {
      pending.delete(c.id);
    }
  }

  function render() {
    list.replaceChildren();
    pins.replaceChildren();
    if (!comments.length)
      list.append(
        el('p', canComment ? '选择「标注」后，点击或拖框写下评论。' : '此画板暂无标注。', 'muted')
      );
    comments.forEach((c, index) => {
      const number = index + 1;
      const pin = el('span', number, 'pin');
      pin.style.left = (c.x / board.width) * 100 + '%';
      pin.style.top = (c.y / board.height) * 100 + '%';
      pins.append(pin);
      const row = el('div', null, 'comment-row');
      row.dataset.commentId = c.id;
      row.append(
        button(
          `${number}  ${c.author} · ${c.body}`,
          () => {
            highlight = { id: c.id, box: selectComment(c) };
          },
          'comment-preview'
        )
      );
      if (c.canDelete === true) {
        const trigger = button(
          pending.has(c.id) ? '删除中…' : failures.has(c.id) ? '重试删除' : '删除',
          () => remove(c, number, trigger),
          'danger-action'
        );
        trigger.disabled = pending.has(c.id);
        const action = pending.has(c.id) ? '正在删除' : trigger.textContent;
        trigger.setAttribute('aria-label', `${action}第 ${number} 条评论`);
        row.append(trigger);
        if (failures.has(c.id)) {
          const message = el('p', failures.get(c.id), 'error');
          message.setAttribute('role', 'alert');
          row.append(message);
        }
      }
      list.append(row);
    });
  }

  list.tabIndex = -1;
  return async function refresh() {
    const current = ++generation;
    const all = await api(endpoint);
    if (!list.isConnected || current !== generation) return;
    comments = all.filter((c) => c.board === board.id && !deleted.has(c.id));
    render();
  };
}
