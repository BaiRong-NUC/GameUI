import { api, el, notice, button, modal, close } from '../shared/ui.js';

export function canRemoveRelease(user, release) {
  return user.admin || (!release.confirmed && release.author === user.id);
}

export function removeReleaseButton(release, reload, label = `删除 V${release.number}`) {
  return button(
    label,
    async () => {
      const body = modal(`删除交付 V${release.number}`);
      const message = el('p', '正在核对删除范围…');
      body.append(message);
      const path = `/releases/${release.id}`;
      let review;
      try {
        review = await api(path + '/removal');
      } catch (error) {
        if (message.closest('dialog[open]')) message.textContent = error.message;
        if (error.status === 404) await reload();
        return;
      }
      if (!message.closest('dialog[open]')) return;
      message.textContent = `「${review.file}」的交付 V${review.number}（${review.confirmed ? '已确认' : '草稿'}）及其 ${review.comments} 条标注将永久删除。`;
      body.append(
        el(
          'p',
          review.latestAfter
            ? `删除后最新交付为 V${review.latestAfter}。`
            : '这是唯一版本。设计文件将保留，可继续导入新版。'
        )
      );
      if (review.affected.length)
        body.append(
          el(
            'p',
            `${review.affected.map((n) => 'V' + n).join('、')} 的变更摘要将${review.comparisonBaseAfter ? `改为对照 V${review.comparisonBaseAfter}` : '以空白为底本'}。`
          )
        );
      if (review.children.length)
        body.append(
          el(
            'p',
            `版本图中的 ${review.children.map((n) => `V${n}`).join('、')} 会保留，底本将显示为不可见。`
          )
        );
      body.append(
        el(
          'p',
          '系统将回收此版本独占的素材、源稿预览和切图包文件。其他版本或文档引用的内容会保留。'
        )
      );
      const cancel = button('取消', close);
      const remove = button(
        '确认删除',
        async () => {
          remove.disabled = cancel.disabled = true;
          let result;
          try {
            result = await api(path, { token: review.token }, 'DELETE');
          } catch (error) {
            if (error.status === 404 || error.status === 409) {
              if (remove.closest('dialog[open]')) close();
              await reload();
            } else remove.disabled = cancel.disabled = false;
            throw error;
          }
          if (remove.closest('dialog[open]')) close();
          await reload();
          notice(
            result.cleanupPending
              ? '版本已删除，部分文件等待重试回收'
              : `已删除交付 V${release.number}`
          );
        },
        'remove-release'
      );
      body.append(cancel, remove);
      cancel.focus();
    },
    'remove-release'
  );
}
