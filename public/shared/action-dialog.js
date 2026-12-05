import { button, close, el, form, modal } from './ui.js';

export function actionDialog(title) {
  const body = modal(title);
  const content = el('div', null, 'action-dialog-content');
  body.append(content);
  return content;
}

export function dialogForm(body, fields, label, pending, action, destructive = false) {
  form(body, label, action, pending)(...fields);
  const submit = body.querySelector('[type=submit]');
  if (destructive) submit.className = 'danger-confirm';
  const footer = el('div', null, 'dialog-actions');
  const cancel = button('取消', close);
  submit.after(footer);
  footer.append(cancel, submit);
  if (destructive) cancel.focus();
}
