import { api, close, el, field, form, input, modal, notice } from '../shared/ui.js';

export function forkRelease(doc, row, reload) {
  const body = modal(`复制 V${row.number} 为草稿`);
  body.append(
    el('p', `新草稿将使用「${doc.name}」交付 V${row.number} 的画板、素材和切图包。`, 'muted')
  );
  const note = input('note', 'text', `基于 V${row.number} 创建`);
  note.required = true;
  note.maxLength = 1000;
  form(body, '创建草稿', async (data) => {
    const result = await api(`/releases/${row.id}/fork`, {
      head: doc.releases[0].id,
      revision: row.revision,
      note: data.get('note')
    });
    close();
    await reload(result);
    notice(`已从 V${row.number} 创建 V${result.number}`);
  })(field('版本说明', note));
}
