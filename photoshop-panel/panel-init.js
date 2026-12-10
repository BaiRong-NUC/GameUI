const { app, action } = require('photoshop');
const { run, canUpload } = require('./workbench.js');
const { send } = require('./panel.js');
const { installUploadOptions } = require('./upload-options.js');
const { bindSliceMarks } = require('./slice-marks.js');

installUploadOptions({
  app,
  action,
  canUpload,
  onUpload: (options) => run(() => send(options.scope, options))
});
const refreshSlice = bindSliceMarks(run);

const el = (id) => document.getElementById(id);
const views = {
  upload: 'upload-view',
  slice: 'slice-marks',
  settings: 'settings-view',
  help: 'help-view'
};
let tab = 'upload';
function showView(view) {
  if (view === 'slice' || view === 'upload') tab = view;
  for (const [name, id] of Object.entries(views))
    el(id).style.display = name === view ? 'flex' : 'none';
  for (const name of ['upload', 'slice']) {
    const active = name === tab;
    el(`tab-${name}`).classList.toggle('active', active);
    el(`tab-${name}`)
      .querySelector('img')
      .setAttribute('src', `icons/${name}${active ? '' : '-inactive'}.png`);
    el(`tab-${name}`).setAttribute('aria-selected', String(active));
  }
  el('footer').style.display = view === tab ? 'flex' : 'none';
  el('tabs').style.display = view === tab ? 'flex' : 'none';
  el('pages').scrollTop = 0;
  if (view === 'slice') void refreshSlice();
}
for (const name of ['upload', 'slice']) el(`tab-${name}`).onclick = () => showView(name);
el('team').onclick = el('settings-open').onclick = () => showView('settings');
el('settings-back').onclick = el('help-back').onclick = () => showView(tab);
el('slice-help').onclick = () => showView('help');
el('disconnect').addEventListener('click', () => showView('upload'));
showView(tab);
