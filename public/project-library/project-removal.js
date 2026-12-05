import { api, button, close, el, field, input, modal, notice } from '../shared/ui.js';

export async function reviewProjectRemoval(project, refresh) {
  const path = `/projects/${project.id}`;
  const body = modal('核对项目删除范围');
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
  const target = `「${review.name}」 · #${review.id}`;
  message.textContent = `将永久删除项目 ${target}，包括 ${review.groups} 个分组、${review.documents} 份设计文件、${review.versions} 个交付版本和 ${review.comments} 条标注。`;
  body.append(
    el('p', `该项目的 ${review.members} 位成员将失去项目访问权限，项目邀请同时失效。`, 'muted')
  );
  const cancel = button('取消', close);
  const actions = el('div', null, 'project-removal-actions');
  actions.append(
    cancel,
    button(
      '继续删除',
      () => {
        const final = modal('确认永久删除项目');
        const name = input('projectName');
        name.autocomplete = 'off';
        const remove = button(
          '永久删除项目',
          async () => {
            remove.disabled = true;
            let result;
            try {
              result = await api(path, { token: review.token, name: name.value }, 'DELETE');
            } catch (err) {
              if (err.status === 409 || err.status === 404) {
                if (name.closest('dialog[open]')) close();
                await refresh();
              } else remove.disabled = name.value !== review.name;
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
          'project-delete-confirm'
        );
        remove.disabled = true;
        name.oninput = () => {
          remove.disabled = name.value !== review.name;
        };
        const buttons = el('div', null, 'project-removal-actions');
        buttons.append(button('取消', close), remove);
        final.append(
          el('p', `删除 ${target} 后无法恢复。`),
          field('输入完整项目名称', name),
          buttons
        );
        name.focus();
      },
      'remove-release'
    )
  );
  body.append(actions);
  cancel.focus();
}
