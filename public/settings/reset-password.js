import { api, button, close, el, field, form, input, modal, notice } from '../shared/ui.js';
import { avatar } from '../identity/avatars.js';

export function resetPassword(account) {
  const body = modal('重置密码');
  const identity = el('div', null, 'reset-identity');
  identity.append(avatar(account), el('strong', account.name));
  body.append(identity);
  const add = form(
    body,
    '确认重置',
    async (values) => {
      const password = values.get('password');
      if (password !== values.get('confirmation')) throw Error('两次输入的密码不一致');
      await api(`/settings/members/${account.id}/password`, { password }, 'PUT');
      if (body.contains(editor)) close();
      notice(`已重置 ${account.name} 的密码`);
    },
    '重置中…'
  );
  const editor = body.querySelector('form');
  editor.className = 'password-editor';
  for (const [name, label] of [
    ['password', '新密码'],
    ['confirmation', '确认新密码']
  ]) {
    const control = input(name, 'password');
    Object.assign(control, {
      required: true,
      minLength: 10,
      maxLength: 128,
      autocomplete: 'new-password'
    });
    control.placeholder = name === 'password' ? '10–128 个字符' : '再次输入新密码';
    const row = el('div', null, 'password-row');
    const toggle = button('', () => {
      const reveal = control.type === 'password';
      control.type = reveal ? 'text' : 'password';
      toggle.setAttribute('aria-label', (reveal ? '隐藏' : '显示') + label);
      toggle.dataset.visible = String(reveal);
    });
    toggle.setAttribute('aria-label', '显示' + label);
    row.append(field(label, control), toggle);
    add(row);
  }
  add(el('p', `保存后，${account.name} 将使用新密码登录工作台。`, 'muted'));
  const actions = el('div', null, 'password-actions');
  actions.append(button('取消', close), editor.querySelector('[type=submit]'));
  editor.append(actions);
  document.querySelector('#dialog').addEventListener('close', () => editor.reset(), { once: true });
  editor.elements.password.focus();
}
