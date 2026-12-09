import { el, button, input, modal, close, form } from '../shared/ui.js';

const labels = { selected: '仅更新包中画板', full: '完整替换' };

export function reviewImportScope(review, documentName, save, cancel = close) {
  const body = modal('核对画板更新范围');
  body.append(el('strong', `${documentName} · 当前底本为交付 V${review.number}`));
  const choices = el('fieldset', null, 'scope-choices'),
    summary = el('section', null, 'scope-removals');
  summary.setAttribute('aria-live', 'polite');
  let choice = review.scope;
  if (choice)
    choices.append(
      el('legend', '交付清单已声明范围'),
      el('strong', choice === 'layers' ? '仅更新选中图层' : labels[choice])
    );
  else {
    choices.append(el('legend', '旧交付包未声明范围，请选择'));
    for (const [value, label] of Object.entries(labels)) {
      const radio = input('scope', 'radio', value),
        option = el('label');
      radio.required = true;
      radio.onchange = () => {
        choice = value;
        render();
      };
      option.append(radio, el('span', label));
      choices.append(option);
    }
  }
  form(body, '确认保存草稿', async () => {
    if (choice && !review.choices[choice].error) await save(choice, review.choices[choice].token);
  })(choices, summary);
  const submit = body.querySelector('button[type=submit]');
  body.append(button('取消', cancel));
  function render() {
    const option = review.choices[choice];
    submit.disabled = !option || !!option.error;
    summary.replaceChildren();
    if (!choice) {
      summary.append(el('p', '选择后会显示预计从新草稿移除的画板和切图。'));
      return;
    }
    if (option.error) {
      summary.append(el('p', option.error, 'error'));
      return;
    }
    const { removed } = option;
    summary.append(
      el(
        'p',
        choice === 'layers'
          ? '按图层 ID 更新，保留其他切图。'
          : choice === 'selected'
            ? '保留包外画板；包内画板缺少的原切图会从新草稿移除。'
            : '按照本包重建画板清单，包内缺少的原画板和切图会从新草稿移除。'
      )
    );
    const boards = removed.filter((i) => i.kind === 'board').length;
    summary.append(el('h3', `预计移除 ${boards} 个画板、${removed.length - boards} 张切图`));
    if (removed.length) {
      const list = el('ul');
      for (const item of removed) {
        const li = el('li');
        li.append(
          el('strong', `${item.kind === 'board' ? '画板' : item.board + ' · 切图'} · ${item.name}`),
          el('small', `#${item.key}　${item.path}`, 'mono')
        );
        list.append(li);
      }
      summary.append(list);
    }
    summary.append(el('small', '已确认的历史交付仍可查看和下载。', 'muted'));
  }
  render();
}
