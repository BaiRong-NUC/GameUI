import { api, input, field, modal, close, form } from '../shared/ui.js';

export function newProject(reload) {
  const body = modal('新建项目'),
    name = input('name');
  name.required = true;
  form(body, '创建项目', async (values) => {
    const p = await api('/projects', Object.fromEntries(values));
    close();
    await reload(p.id);
  })(field('项目名称', name));
}
