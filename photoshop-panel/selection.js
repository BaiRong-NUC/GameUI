// Photoshop supplies siblings from the front of the stack to the back.
function planSlices(nodes, selectedIds, wholeBoard, markedOnly = false) {
  const tasks = [];
  const selectedBranches = new Set();
  function markSelection(node) {
    let selected = selectedIds.has(node.item.layerId);
    for (const child of node.children || []) {
      if (markSelection(child)) selected = true;
    }
    if (selected) selectedBranches.add(node);
    return selected;
  }
  if (!wholeBoard) nodes.forEach(markSelection);
  // A composite already contains its visible children. Export switched-off branches
  // separately so their pixels can also be used in the library.
  function visit(siblings, inside, covered = false, insideMark = false) {
    let clipped = [];
    for (const node of siblings) {
      if (node.clipped) {
        clipped.push(node);
        continue;
      }
      const stack = clipped;
      clipped = [];
      const chosen = inside || selectedIds.has(node.item.layerId);
      const selected = chosen || selectedBranches.has(node);
      const concealed = node.ownHidden ?? node.item.hidden;
      const available = !covered || concealed;
      const overlays = stack.filter((part) => !(part.ownHidden ?? part.item.hidden));
      const hasPixels = node.item.width && node.item.height && node.item.type !== 'adjustment';
      const stackSelected = overlays.some((part) => selectedBranches.has(part));
      const automatic = !markedOnly && !insideMark;
      const autoBase =
        automatic &&
        available &&
        ((overlays.length && (selected || stackSelected)) ||
          (node.composite && selected) ||
          (!node.children && chosen));
      const exportBase = hasPixels && ((node.mark && selected) || autoBase);
      if (exportBase) tasks.push({ ...node, overlays });
      for (const part of stack) {
        const chosenPart = inside || selectedBranches.has(part);
        if (part.mark && chosenPart && part.item.width && part.item.height) {
          tasks.push({
            ...node,
            item: part.item,
            mark: part.mark,
            overlays: stack.filter((other) => other === part || overlays.includes(other)),
            reveal: part.layer
          });
          continue;
        }
        if (
          !automatic ||
          node.mark ||
          !(part.ownHidden ?? part.item.hidden) ||
          !hasPixels ||
          !chosenPart
        )
          continue;
        // A clipped alternative needs its base, just as it does in Photoshop.
        tasks.push({
          ...node,
          item: { ...node.item, name: part.item.name, layerId: part.item.layerId, hidden: true },
          overlays: stack.filter((other) => other === part || overlays.includes(other)),
          reveal: part.layer
        });
      }
      if (node.children)
        visit(
          node.children,
          chosen,
          !!exportBase || (covered && !concealed),
          insideMark || !!node.mark
        );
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
      (child) =>
        !(child.ownHidden ?? child.item.hidden) &&
        !child.clipped &&
        child.item.type === 'adjustment'
    )
  );
}

module.exports = { planSlices, groupComposite };
