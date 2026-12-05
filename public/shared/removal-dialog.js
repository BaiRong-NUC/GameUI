import { el, modal } from './ui.js';

export function removalDialog(title) {
  const body = modal(title);
  const content = el('div', null, 'removal-content');
  body.append(content);
  return content;
}
