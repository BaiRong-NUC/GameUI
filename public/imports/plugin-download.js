import { api, appUrl, button, el, link, modal } from '../shared/ui.js';
import { loadingState, loadFailure } from '../shared/loading.js';

function downloadIcon() {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(icon.namespaceURI, 'path');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.classList.add('plugin-download-icon');
  path.setAttribute('d', 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4');
  icon.append(path);
  return icon;
}

export function pluginDownloadButton() {
  const entry = button('PS 插件下载', openPluginDownload);
  entry.prepend(downloadIcon());
  entry.setAttribute('aria-haspopup', 'dialog');
  return entry;
}

export async function openPluginDownload() {
  const panel = el('section', null, 'plugin-download-panel');
  modal('PS 插件下载').append(panel);
  panel.append(loadingState('正在获取插件版本…', true));
  try {
    const { name, version, minVersion } = await api('/photoshop/plugin');
    const identity = el('div', null, 'plugin-identity');
    const mark = el('span', 'Ps', 'plugin-mark');
    mark.setAttribute('aria-hidden', 'true');
    const details = el('div');
    const title = el('h3', name);
    title.append(el('small', `v${version}`));
    const minimum = minVersion.replace(/\.0$/, '');
    const requirement =
      minimum === '24.0' ? 'Photoshop 2023（24.0）或更高版本' : `Photoshop ${minimum} 或更高版本`;
    details.append(title, el('p', requirement));
    identity.append(mark, details);

    function option(format, heading, description) {
      const row = el('div', null, 'plugin-install-option');
      const instructions = el('div');
      instructions.append(el('strong', heading), el('p', description));
      const path = `/photoshop/GameUI-Delivery.${format}?v=${encodeURIComponent(version)}`;
      const download = link(`下载 ${format.toUpperCase()}`, appUrl(path));
      download.classList.toggle('primary', format === 'zip');
      download.prepend(downloadIcon());
      row.append(instructions, download);
      return row;
    }
    panel.replaceChildren(
      identity,
      option(
        'zip',
        '手动安装',
        '退出 Photoshop，解压 ZIP，将 GameUI-Delivery 文件夹放入安装目录下的 Plug-ins。更新时请替换同名文件夹。'
      ),
      option('ccx', 'Creative Cloud 安装', '双击 CCX 文件，按提示完成安装。'),
      el('p', '安装或更新后，请重启 Photoshop。', 'plugin-restart')
    );
  } catch (error) {
    panel.replaceChildren(loadFailure(error.message, openPluginDownload));
  }
}
