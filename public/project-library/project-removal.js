import { api, button, close, el, field, input, notice } from '../shared/ui.js';
import { removalDialog } from '../shared/removal-dialog.js';

export async function reviewProjectRemoval(project, refresh) {
  const path = `/projects/${project.id}`;
  const body = removalDialog('核对项目删除范围');
  const message = el('p', '正在核对项目内容…');
  body.append(message);
  let review;
  try {
    review = await api(path + '/removal');
  } catch (err) {
    message.textContent = err.message;
    await refresh();
    return;
  }
  if (!message.closest('dialog[open]')) return;
  const target = el('strong', review.name, 'removal-project-name');
  message.replaceWith(target);
  const stats = el('dl', null, 'removal-stats');
  for (const [label, count] of [
    ['分组', review.groups],
    ['设计文件', review.documents],
    ['交付版本', review.versions],
    ['标注', review.comments]
  ]) {
    const item = el('div');
    item.append(el('dt', label), el('dd', count));
    stats.append(item);
  }
  body.append(
    stats,
    el('p', `删除后，${review.members} 位成员将失去项目访问权限，项目邀请也将失效。`, 'muted')
  );
  const cancel = button('取消', close);
  const actions = el('div', null, 'removal-footer');
  actions.append(
    cancel,
    button(
      '继续删除',
      () => {
        const final = removalDialog('确认永久删除项目');
        const name = input('projectName');
        name.autocomplete = 'off';
        const remove = button(
          '永久删除项目',
          async () => {
            remove.disabled = true;
            name.readOnly = true;
            let result;
            try {
              result = await api(path, { token: review.token, name: name.value }, 'DELETE');
            } catch (err) {
              if (err.status === 409 || err.status === 404) {
                if (name.closest('dialog[open]')) close();
                await refresh();
              } else {
                name.readOnly = false;
                remove.disabled = name.value !== review.name;
              }
              throw err;
            }
            if (name.closest('dialog[open]')) close();
            await refresh();
            notice(
              result.cleanupPending
                ? '项目已删除，部分文件等待回收'
                : `已删除项目「${review.name}」`
            );
          },
          'danger-confirm'
        );
        remove.disabled = true;
        name.oninput = () => {
          remove.disabled = name.value !== review.name;
        };
        const buttons = el('div', null, 'removal-footer');
        buttons.append(button('取消', close), remove);
        final.append(
          target,
          el('p', '项目及其内容删除后无法恢复。', 'muted'),
          field('输入完整项目名称', name),
          buttons
        );
        name.focus();
      },
      'danger-confirm'
    )
  );
  body.append(actions);
  cancel.focus();
}
