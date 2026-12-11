import { actionMenu } from '../shared/action-menu.js';
import { api, button, close, el, field, modal } from '../shared/ui.js';

function menuItem(label, path, action, className) {
  const item = button(label, action, className);
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const line = document.createElementNS(icon.namespaceURI, 'path');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  line.setAttribute('d', path);
  icon.append(line);
  item.prepend(icon);
  return item;
}

export function commentActions(
  container,
  { comment, number, endpoint, canEdit, location, refresh, removed }
) {
  if (!canEdit && comment.canDelete !== true) return;
  const more = el('button', null, 'comment-more');
  more.type = 'button';
  more.setAttribute('aria-label', `第 ${number} 条评论的更多操作`);
  const menu = actionMenu(more, `comment-actions-${location}-${comment.id}`);
  menu.classList.add('comment-action-menu');
  container.append(more, menu);
  function show(editing) {
    menu.hidePopover();
    const body = modal(editing ? '编辑评论' : '删除该评论');
    const dialog = body.closest('dialog');
    const form = el('form', null, 'comment-action-dialog');
    const input = el('textarea');
    if (editing) {
      input.value = comment.body;
      input.required = true;
      input.maxLength = 1500;
      form.append(field('评论内容', input));
    } else form.append(el('p', '该评论下的回复都会一并删除'));
    const error = el('p', null, 'error');
    error.setAttribute('role', 'alert');
    const actions = el('div', null, 'comment-dialog-actions');
    const cancel = button('取消', close);
    const save = el(
      'button',
      editing ? '保存' : '删除',
      editing ? 'comment-submit' : 'comment-delete'
    );
    save.type = 'submit';
    actions.append(cancel, save);
    form.append(error, actions);
    body.append(form);
    (editing ? input : cancel).focus();
    let busy = false;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (busy) return;
      if (editing && !input.value.trim()) {
        input.focus();
        return;
      }
      busy = save.disabled = true;
      try {
        await api(
          `${endpoint}/${comment.id}`,
          editing
            ? { body: input.value.trim(), previous: comment.body, notifyMentions: false }
            : null,
          editing ? 'PATCH' : 'DELETE'
        );
        if (dialog.open && body.contains(form)) close();
        if (editing) await refresh();
        else await removed();
      } catch (e) {
        error.textContent = e.message;
      } finally {
        busy = save.disabled = false;
      }
    };
  }
  if (canEdit)
    menu.append(menuItem('编辑评论', 'm4 16-1 5 5-1L20 8l-4-4ZM13 7l4 4', () => show(true)));
  if (comment.canDelete === true) {
    const remove = menuItem(
      '删除',
      'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
      () => show(false),
      'danger-action'
    );
    remove.setAttribute('aria-label', `删除第 ${number} 条评论`);
    menu.append(remove);
  }
}
