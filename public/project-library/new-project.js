import { actionDialog, dialogForm } from '../shared/action-dialog.js';
import { api, input, field, close } from '../shared/ui.js';

export function newProject(reload) {
  const body = actionDialog('新建项目'),
    name = input('name');
  name.required = true;
  dialogForm(body, [field('项目名称', name)], '创建项目', '正在创建…', async (values) => {
    const p = await api('/projects', Object.fromEntries(values));
    if (body.closest('dialog[open]')) close();
    await reload(p.id);
  });
  name.focus();
}
