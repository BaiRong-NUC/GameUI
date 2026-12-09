// Photoshop supplies siblings from the front of the stack to the back.
function planSlices(nodes, selectedIds, wholeBoard) {
  const tasks = [];
  const selectedBranches = new Set();
  function markSelection(node) {
    if (node.item.hidden) return false;
    let selected = selectedIds.has(node.item.layerId);
    for (const child of node.children || []) {
      if (markSelection(child)) selected = true;
    }
    if (selected) selectedBranches.add(node);
    return selected;
  }
  if (!wholeBoard) nodes.forEach(markSelection);
  function visit(siblings, inside) {
    let clipped = [];
    for (const node of siblings) {
      if (node.clipped) {
        if (!node.item.hidden) clipped.push(node);
        continue;
      }
      const overlays = clipped;
      clipped = [];
      if (node.item.hidden || !node.item.width || !node.item.height) continue;
      const chosen = inside || selectedIds.has(node.item.layerId);
      const needsComposite = node.composite && selectedBranches.has(node);
      const stackSelected =
        selectedBranches.has(node) || overlays.some((overlay) => selectedBranches.has(overlay));
      if ((chosen || stackSelected) && overlays.length && node.item.type !== 'adjustment') {
        tasks.push({ ...node, overlays });
        continue;
      }
      if (
        (chosen || needsComposite) &&
        (node.composite || !node.children) &&
        node.item.type !== 'adjustment'
      ) {
        tasks.push(node);
      } else if (node.children) {
        visit(node.children, chosen);
      }
    }
  }
  visit(nodes, wholeBoard);
  return tasks;
}

function groupComposite(layer, descriptor, children) {
  if (/^-[hs]-/i.test(layer.name)) return true;
  const effects = Object.values(descriptor.layerEffects || {}).flat();
  return (
    (descriptor.layerFXVisible !== false && effects.some((effect) => effect?.enabled === true)) ||
    (descriptor.hasUserMask && descriptor.userMaskEnabled !== false) ||
    (descriptor.hasVectorMask && descriptor.vectorMaskEnabled !== false) ||
    (descriptor.mode?._value && !['normal', 'passThrough'].includes(descriptor.mode._value)) ||
    (descriptor.opacity !== undefined && descriptor.opacity < 255) ||
    children.some(
      (child) => !child.item.hidden && !child.clipped && child.item.type === 'adjustment'
    )
  );
}

module.exports = { planSlices, groupComposite };
