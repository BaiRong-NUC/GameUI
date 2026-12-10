import { el } from './ui.js';

function position(menu) {
  const anchor = document.getElementById(menu.getAttribute('aria-labelledby'));
  if (!anchor) return;
  const rect = anchor.getBoundingClientRect();
  const gap = 6;
  const width = document.documentElement.clientWidth;
  const below = rect.bottom + gap;
  const top =
    below + menu.offsetHeight <= innerHeight - gap ? below : rect.top - menu.offsetHeight - gap;
  const left =
    menu.dataset.align === 'start'
      ? rect.left
      : menu.dataset.align === 'center'
        ? rect.left + (rect.width - menu.offsetWidth) / 2
        : rect.right - menu.offsetWidth;
  menu.style.left = `${Math.max(gap, Math.min(left, width - menu.offsetWidth - gap))}px`;
  menu.style.top = `${Math.max(gap, Math.min(top, innerHeight - menu.offsetHeight - gap))}px`;
}

function reposition() {
  const menu = document.querySelector('.action-menu:popover-open');
  if (menu) position(menu);
}
window.addEventListener('resize', reposition);
window.addEventListener('scroll', reposition, { capture: true, passive: true });

export function actionMenu(trigger, id, align = 'end') {
  const menu = el('div', null, 'action-menu');
  trigger.id = `${id}-trigger`;
  menu.id = id;
  menu.popover = 'auto';
  menu.dataset.align = align;
  menu.setAttribute('aria-labelledby', trigger.id);
  trigger.setAttribute('popovertarget', id);
  menu.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'open') return;
    menu.style.visibility = 'hidden';
    requestAnimationFrame(() => {
      if (!menu.matches(':popover-open')) return;
      position(menu);
      menu.style.removeProperty('visibility');
    });
  });
  return menu;
}
