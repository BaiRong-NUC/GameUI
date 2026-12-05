// Each horizontal lane ends at a leaf. Shared ancestors belong to the first lane that uses them.
export function branchLayout(releases, preferred = []) {
  const nodes = new Map(releases.map((release) => [release.number, { release, children: [] }]));
  const roots = [];
  for (const node of [...nodes.values()].sort((a, b) => a.release.number - b.release.number)) {
    node.parent = nodes.get(node.release.parentNumber);
    (node.parent?.children ?? roots).push(node);
  }
  const tips = [],
    stack = roots.toReversed();
  while (stack.length) {
    const node = stack.pop();
    node.depth = node.parent ? node.parent.depth + 1 : 0;
    node.root = node.parent?.root ?? node;
    if (!node.children.length) tips.push(node);
    for (const child of node.children.toReversed()) stack.push(child);
  }
  const ranks = new Map(preferred.map((id, i) => [id, i]));
  function rank(node) {
    while (node && !ranks.has(node.release.id)) node = node.parent;
    return node ? ranks.get(node.release.id) : Infinity;
  }
  tips.sort((a, b) => rank(a) - rank(b));
  // Keep all forks of a root together, including orders saved by older clients.
  const groups = new Map();
  for (const tip of tips) {
    if (!groups.has(tip.root)) groups.set(tip.root, []);
    groups.get(tip.root).push(tip);
  }
  const orderedGroups = [...groups.values()];
  let index = 0;
  const lanes = orderedGroups.flat().map((tip, lane) => {
    const path = [];
    for (let node = tip; node && node.lane === undefined; node = node.parent) {
      node.lane = lane;
      path.push(node);
    }
    path.reverse();
    for (const node of path) node.index = index++;
    return path;
  });
  return { nodes, lanes, groups: orderedGroups.map((group) => group.map((tip) => tip.release.id)) };
}

export function ancestry(node) {
  const path = new Set();
  for (; node; node = node.parent) path.add(node.release.number);
  return path;
}
