export const roleName = {
  owner: '项目管理员',
  designer: '美术',
  developer: '研发',
  viewer: '访客'
};

export function projectManagers(project) {
  const appointed = new Set(project.leads.map((person) => person.id));
  return project.members
    .filter((person) => person.admin || person.role === 'owner' || appointed.has(person.id))
    .sort((a, b) => b.admin - a.admin || a.id - b.id);
}
