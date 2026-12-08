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

export function renameProject(project, refresh) {
  const body = actionDialog('重命名项目');
  const name = input('name', 'text', project.name);
  name.required = true;
  name.maxLength = 120;
  dialogForm(body, [field('项目名称', name)], '保存名称', '正在保存…', async (values) => {
    await api(
      `/projects/${project.id}`,
      { name: values.get('name'), previous: project.name },
      'PATCH'
    );
    if (body.closest('dialog[open]')) close();
    await refresh();
  });
  name.focus();
  name.select();
}
