// Small DOM helpers shared by the Glyphwave screens.

export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k in n && typeof v !== 'string') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    n.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

let toastBox;
export function toast(msg, ms = 3800) {
  if (!toastBox) { toastBox = el('div', { class: 'toasts' }); document.body.appendChild(toastBox); }
  const t = el('div', { class: 'toast' }, msg);
  toastBox.appendChild(t);
  let gone = false;
  const close = () => { if (gone) return; gone = true; t.classList.add('out'); setTimeout(() => t.remove(), 400); };
  setTimeout(close, ms);
  return close;
}

export function loadImageFromData(url) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('That file could not be opened as a picture.'));
    img.src = url;
  });
}

export function fileDropTarget(node, onImage, onSet = null) {
  node.addEventListener('dragover', (e) => { e.preventDefault(); node.classList.add('drop'); });
  node.addEventListener('dragleave', () => node.classList.remove('drop'));
  node.addEventListener('drop', async (e) => {
    e.preventDefault(); node.classList.remove('drop');
    const f = [...(e.dataTransfer?.files || [])][0];
    if (!f) return;
    const entry = e.dataTransfer.items?.[0]?.webkitGetAsEntry?.();
    if (onSet && (/\.zip$/i.test(f.name) || entry?.isDirectory)) {
      // a zip or folder of letter pictures
      try { onSet(window.gw.pathForFile(f), f.name); } catch (err) { toast(err.message || String(err)); }
      return;
    }
    try {
      const p = window.gw.pathForFile(f);
      const r = p ? await window.gw.readImage(p) : null;
      const url = r ? r.dataUrl : await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(f); });
      onImage(await loadImageFromData(url), f.name);
    } catch (err) { toast(err.message || String(err)); }
  });
}

export function busy(button, fn) {
  return async (...a) => {
    if (button.disabled) return;
    const old = button.textContent;
    button.disabled = true; button.classList.add('busy');
    try { return await fn(...a); } catch (e) { console.error(e); toast(e.message || String(e)); }
    finally { button.disabled = false; button.classList.remove('busy'); button.textContent = old; }
  };
}

export function modal(title, body, actions = []) {
  const close = () => back.remove();
  const back = el('div', { class: 'modal-back', onclick: (e) => { if (e.target === back) close(); } },
    el('div', { class: 'modal' },
      el('div', { class: 'modal-head' }, el('h2', {}, title), el('button', { class: 'btn ghost icon', onclick: close, title: 'Close' }, '✕')),
      el('div', { class: 'modal-body' }, body),
      actions.length ? el('div', { class: 'modal-foot' }, ...actions.map((a) => el('button', { class: 'btn ' + (a.primary ? 'primary' : ''), onclick: async () => { if ((await a.onclick?.()) !== false) close(); } }, a.label))) : null));
  document.body.appendChild(back);
  return close;
}

// Load a font file into the page so text can be previewed with it.
const loadedFaces = new Map();
export async function useFontFile(file, bytes = null) {
  if (loadedFaces.has(file)) return loadedFaces.get(file);
  const data = bytes || await window.gw.fonts.bytes(file);
  const name = 'gwprev' + loadedFaces.size;
  try {
    const face = new FontFace(name, data);
    await face.load();
    document.fonts.add(face);
    loadedFaces.set(file, name);
    return name;
  } catch {
    loadedFaces.set(file, null);
    return null;
  }
}

export function canvasToPngBytes(canvas) {
  return new Promise((res) => canvas.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/png'));
}

export function grayToCanvas(gray, colour = [230, 245, 255]) {
  const c = document.createElement('canvas'); c.width = gray.width; c.height = gray.height;
  const id = new ImageData(gray.width, gray.height);
  for (let i = 0; i < gray.data.length; i++) { id.data[i * 4] = colour[0]; id.data[i * 4 + 1] = colour[1]; id.data[i * 4 + 2] = colour[2]; id.data[i * 4 + 3] = Math.min(255, gray.data[i] * 255); }
  c.getContext('2d').putImageData(id, 0, 0);
  return c;
}
