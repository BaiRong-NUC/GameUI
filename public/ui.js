export const $ = (selector, root = document) => root.querySelector(selector);
export async function api(url, data, method) {
  const options = { method: method || (data ? 'POST' : 'GET') };
  if (data instanceof FormData) options.body = data;
  else if (data) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch('/api' + url, options),
    result = await response.json();
  if (!response.ok)
    throw Object.assign(Error(result.error || '请求失败'), { status: response.status });
  return result;
}
export function el(tag, content, cls) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (cls) node.className = cls;
  return node;
}
let toastTimer;
export function notice(message) {
  const out = $('#toast');
  out.textContent = message;
  out.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => out.classList.remove('on'), 5500);
}
export const handle = (fn) => async (e) => {
  try {
    await fn(e);
  } catch (err) {
    notice(err.message);
  }
};
export function button(label, fn, cls = '') {
  const node = el('button', label, cls);
  node.type = 'button';
  node.addEventListener('click', handle(fn));
  return node;
}
export function link(label, url, cls = 'button') {
  const node = el('a', label, cls);
  node.href = url;
  node.download = '';
  return node;
}
export function input(name, type = 'text', value = '') {
  const n = el('input');
  Object.assign(n, { name, type, value });
  return n;
}
export function field(label, control) {
  const l = el('label', label, 'field');
  l.append(control);
  return l;
}
export function select(list, value) {
  const n = el('select');
  for (const [v, name] of list) {
    const o = el('option', name);
    o.value = v;
    n.append(o);
  }
  if (value != null) n.value = value;
  return n;
}
export function modal(title) {
  const d = $('#dialog');
  if (d.open) d.close();
  $('.dialog-head h2').textContent = title;
  const body = $('#dialog-body');
  body.replaceChildren();
  d.showModal();
  return body;
}
export const close = () => $('#dialog').close();
$('#close').onclick = close;
export function form(parent, submit, action, pendingLabel) {
  const n = el('form'),
    err = el('p', '', 'error'),
    save = el('button', submit, 'primary');
  save.type = 'submit';
  parent.append(n);
  n.append(err, save);
  n.onsubmit = async (e) => {
    e.preventDefault();
    save.disabled = true;
    if (pendingLabel) save.textContent = pendingLabel;
    err.textContent = '';
    try {
      await action(new FormData(n));
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      save.disabled = false;
      if (pendingLabel) save.textContent = submit;
    }
  };
  return (...fields) => err.before(...fields);
}
export const roleName = { owner: '管理员', designer: '美术', developer: '研发', viewer: '访客' };
export const kindName = { board: '画板', slice: '切图', source: '源稿' };
export const time = (value) =>
  new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
export const assetUrl = (rid, aid, action = 'preview') =>
  `/api/releases/${rid}/assets/${aid}/${action}`;
export function image(url, alt) {
  const img = el('img');
  img.src = url;
  img.alt = alt;
  img.draggable = false;
  return img;
}
export function brand() {
  const box = el('div', null, 'brand');
  box.append(el('i', '', 'brand-mark'), el('strong', 'GameUI'), el('small', 'Studio'));
  return box;
}
