import { avatar } from '../identity/avatars.js';
import { el } from '../shared/ui.js';

export function memberMentions(text, members, id) {
  const list = el('div', null, 'comment-mentions');
  list.id = id;
  list.hidden = true;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '团队成员');
  text.setAttribute('aria-controls', id);
  text.setAttribute('aria-autocomplete', 'list');
  let start,
    selected,
    choices = [];
  function close() {
    list.hidden = true;
    text.removeAttribute('aria-activedescendant');
  }
  function highlight(index) {
    selected = index;
    for (const [i, option] of [...list.children].entries())
      option.setAttribute('aria-selected', i === index);
    const option = list.children[index];
    text.setAttribute('aria-activedescendant', option.id);
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
  }
  function choose(index) {
    const value = `@${choices[index].name} `;
    if (text.value.length - (text.selectionEnd - start) + value.length > text.maxLength) return;
    text.setRangeText(value, start, text.selectionEnd, 'end');
    text.focus({ preventScroll: true });
    text.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  }
  function update() {
    const prefix = text.value.slice(0, text.selectionStart);
    const match = /(?:^|[^\w@])@([^@\n]*)$/u.exec(prefix);
    if (!match || /\s$/.test(match[1]) || text.readOnly) return close();
    const query = match[1].toLocaleLowerCase();
    choices = members.filter((p) => !p.removed && p.name.toLocaleLowerCase().includes(query));
    if (!choices.length) return close();
    start = prefix.length - match[1].length - 1;
    list.replaceChildren(
      ...choices.map((person, index) => {
        const option = el('div');
        option.id = `${id}-${person.id}`;
        option.setAttribute('role', 'option');
        option.append(avatar(person), el('span', person.name));
        option.onpointerdown = (e) => e.preventDefault();
        option.onclick = () => choose(index);
        return option;
      })
    );
    list.hidden = false;
    highlight(0);
  }
  text.addEventListener('input', update);
  text.addEventListener('click', update);
  text.addEventListener('blur', close);
  text.addEventListener('keydown', (e) => {
    if (list.hidden || e.isComposing) return;
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return close();
    if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Enter') choose(selected);
    else if (e.key === 'Escape') close();
    else highlight((selected + (e.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length);
  });
  return list;
}
