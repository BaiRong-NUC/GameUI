// Called after a successful whole-document inventory, including a PSD with no artboards left.
async function chooseRemovals(docName, boards) {
  const dialog = document.createElement('dialog');
  dialog.className = 'removal-dialog';
  const heading = document.createElement('h3');
  heading.textContent = `从网站移除 ${docName} 中已删除的画板`;
  const list = document.createElement('div');
  list.className = 'removal-list';
  const selected = new Set(boards.map((b) => b.asset));
  const confirm = document.createElement('button');
  function updateCount() {
    confirm.textContent = `移除选中的 ${selected.size} 张`;
    confirm.disabled = !selected.size;
  }
  for (const board of boards) {
    const row = document.createElement('button');
    row.className = 'removal-option';
    row.setAttribute('role', 'checkbox');
    const tick = document.createElement('span');
    const update = () => {
      const checked = selected.has(board.asset);
      row.setAttribute('aria-checked', String(checked));
      tick.textContent = checked ? '☑' : '☐';
    };
    update();
    row.onclick = () => {
      if (selected.has(board.asset)) selected.delete(board.asset);
      else selected.add(board.asset);
      update();
      updateCount();
    };
    row.appendChild(tick);
    if (board.thumbnail) {
      const img = document.createElement('img');
      img.src = board.thumbnail;
      img.alt = '';
      row.appendChild(img);
    }
    const label = document.createElement('span');
    label.textContent = `${board.names.join(' → ')} · PS 图层 #${board.layerKey}`;
    row.appendChild(label);
    list.appendChild(row);
  }
  const actions = document.createElement('div');
  actions.className = 'removal-actions';
  const keep = document.createElement('button');
  keep.textContent = '全部保留';
  keep.onclick = () => dialog.close();
  let ids = [];
  confirm.onclick = () => {
    ids = [...selected];
    dialog.close();
  };
  updateCount();
  actions.appendChild(keep);
  actions.appendChild(confirm);
  dialog.appendChild(heading);
  dialog.appendChild(list);
  dialog.appendChild(actions);
  document.body.appendChild(dialog);
  try {
    await dialog.uxpShowModal({
      title: '核对已删除的画板',
      resize: 'both',
      size: { width: 440, height: 340 }
    });
    return ids;
  } finally {
    dialog.remove();
  }
}

module.exports = { chooseRemovals };
