import { roleName } from '../identity/roles.js';
import { el } from '../shared/ui.js';

const designDownloads = 'PSD/PSB 源稿、画板原图、切图和切图包、Unity 布局';
const projectBoards = '已加入项目的草稿和已发布画板';
const columns = ['身份', '可见画板', '管理与协作', '可下载内容'];
const roles = [
  [
    '工作台管理员',
    '所有项目的草稿和已发布画板',
    '新建或删除项目，任命项目管理员，管理工作台账号和重置密码。可管理各项目的成员、文件和版本，确认交付、评论和回复。',
    designDownloads
  ],
  [
    roleName.owner,
    '负责项目的草稿和已发布画板',
    '给项目改名，邀请或移出成员，调整成员角色。可管理本项目的文件夹、画板和版本，确认交付、评论和回复。可删除已移出本项目或工作台的成员在本项目留下的评论。',
    designDownloads
  ],
  [
    roleName.designer,
    projectBoards,
    '创建文件夹，上传、修改和发布自己文件夹内的设计，维护自己创建的未分组文件。可评论和回复。',
    designDownloads
  ],
  [
    roleName.developer,
    projectBoards,
    '查看图层尺寸、标注和版本记录，可评论和回复。设计内容只读。',
    '已发布版本的切图、切图包和 Unity 布局'
  ],
  [
    `${roleName.viewer}（游客）`,
    projectBoards,
    '查看标注，可评论和回复。设计内容只读。',
    '无下载权限'
  ]
];

export function roleGuide() {
  const guide = el('details', null, 'role-guide');
  const title = '角色权限表';
  const table = el('table');
  table.setAttribute('aria-label', title);
  const header = table.createTHead().insertRow();
  for (const label of columns) {
    const cell = el('th', label);
    cell.scope = 'col';
    header.append(cell);
  }
  const body = table.createTBody();
  for (const [role, ...permissions] of roles) {
    const row = body.insertRow();
    const name = el('th', role);
    name.scope = 'row';
    row.append(name);
    permissions.forEach((value, index) => {
      const cell = row.insertCell();
      cell.dataset.label = columns[index + 1];
      cell.textContent = value;
    });
  }
  guide.append(
    el('summary', title),
    table,
    el('p', '美术、研发和游客都可以兼任项目管理员，在获任命的项目内按项目管理员权限操作。'),
    el('p', '工作台管理员、该项目的项目管理员和提交该版本的美术，可以重命名或删除该版本。'),
    el(
      'p',
      '所有登录成员都能查看数据大屏。同一项目的成员在项目库看到相同的文件数、存储占用、版本分支数和交付版本数。'
    )
  );
  return guide;
}
