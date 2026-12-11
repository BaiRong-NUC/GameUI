import { button, el } from './ui.js';

export function loadingState(label, compact = false) {
  const state = el('div', null, compact ? 'loading-inline' : 'page-state');
  state.setAttribute('role', 'status');
  const art = el('i', null, compact ? 'loading-spinner' : 'loading-art');
  art.setAttribute('aria-hidden', 'true');
  state.append(art, el('span', label));
  return state;
}

export function loadFailure(message, retry) {
  const state = el('div', null, 'page-state load-error');
  state.setAttribute('role', 'alert');
  const mark = el('i', '!', 'load-error-icon');
  mark.setAttribute('aria-hidden', 'true');
  state.append(mark, el('strong', '加载失败'), el('span', message), button('重试', retry));
  return state;
}
