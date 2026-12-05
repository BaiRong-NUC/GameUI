import { api, button, close, el, field, form, modal, notice, select } from '../shared/ui.js';
import { roleName } from './roles.js';

export function avatar(person) {
  const mark = el('span', Array.from(person.name.trim())[0]?.toLocaleUpperCase(), 'person-avatar');
  mark.dataset.tone = person.id % 6;
  mark.setAttribute('aria-hidden', 'true');
  mark.title = person.name;
  return mark;
}

export function projectPeople(project, onLeadChanged) {
  const people = [...project.members].sort(
    (a, b) => Number(b.id === project.lead?.id) - Number(a.id === project.lead?.id)
  );
  const trigger = button(
    '',
    () => {
      const list = modal('项目成员');
      for (const person of people) {
        const entry = el('div', null, 'person-line');
        entry.append(
          avatar(person),
          el('strong', person.name),
          el('small', (person.id === project.lead?.id ? '负责人 · ' : '') + roleName[person.role])
        );
        list.append(entry);
      }
      if (!people.length) list.append(el('p', '本项目暂无成员', 'muted'));
      if (onLeadChanged && people.length) {
        const lead = select(
          [['', '暂未指定'], ...people.map((person) => [person.id, person.name])],
          project.lead?.id ?? ''
        );
        lead.setAttribute('aria-label', '项目负责人');
        form(list, '保存负责人', async () => {
          const uid = lead.value ? Number(lead.value) : null;
          await api(`/projects/${project.id}/lead`, { uid }, 'PATCH');
          close();
          await onLeadChanged();
          notice(
            uid === null
              ? '已清除项目负责人'
              : `项目负责人已更新为 ${lead.selectedOptions[0].textContent}`
          );
        })(field('项目负责人', lead));
      }
    },
    'people-trigger'
  );
  trigger.setAttribute('aria-label', `查看项目成员，共 ${people.length} 人`);
  trigger.setAttribute('aria-haspopup', 'dialog');
  for (const person of people.slice(0, 4)) trigger.append(avatar(person));
  trigger.append(
    el('span', people.length > 4 ? `+${people.length - 4}` : `${people.length} 人`, 'people-count')
  );
  return trigger;
}
