// Screen 3: "Write with my own drawn letters" (letter sets + text composer + PNG export)
import { LetterWorkspace, slider } from './workspace.mjs';
import { el, toast, busy, canvasToPngBytes, loadImageFromData } from './ui.mjs';
import { sheetMetrics, layoutText, DEFAULT_SHEET_ORDER } from '../core/lettering.mjs';
import { prepareGlyph, renderGlyph } from '../core/smooth.mjs';

export class LetteringView {
  constructor(root, app) {
    this.app = app;
    this.sets = [];
    this.current = null; // loaded set { ...json, images: {ch: HTMLImageElement} }
    const col = el('div', { class: 'sets-col' },
      el('h3', {}, 'My letter sets'),
      el('button', { class: 'btn primary wide', onclick: () => this.showEditor() }, '+ New set from a picture'),
      this.setList = el('div', { class: 'set-list' }));
    this.editorPane = el('div', { class: 'pane editor-pane' });
    this.composerPane = el('div', { class: 'pane composer-pane' });
    root.append(col, el('div', { class: 'lettering-body' }, this.editorPane, this.composerPane));
    this._buildEditor();
    this._buildComposer();
    this.refreshSets().then(() => { if (this.sets.length) this.openSet(this.sets[0].id); else this.showEditor(); });
  }

  // ---------- editor ----------
  _buildEditor() {
    const main = el('div', { class: 'view-main' });
    const side = el('aside', { class: 'side' });
    this.editorPane.append(main, side);
    this.ws = new LetterWorkspace(main, { mode: 'alpha', textLabel: 'Letters in order', textPlaceholder: 'ABC…', defaultText: DEFAULT_SHEET_ORDER });
    this.bgColour = null; this.tolerance = 40; this.softness = 40;
    this.flood = el('input', { type: 'checkbox', onchange: () => this.ws.detect() });
    this.swatch = el('span', { class: 'swatch', title: 'Background colour being removed' });
    this.ws.bgOptions = () => ({ color: this.bgColour, tolerance: this.tolerance, softness: this.softness, mode: this.flood.checked ? 'flood' : 'color' });
    const origDetect = this.ws.detect.bind(this.ws);
    this.ws.detect = () => { origDetect(); if (this.ws.bgColour) this.swatch.style.background = `rgb(${this.ws.bgColour.map(Math.round).join(',')})`; };
    this.ws.onChange = () => { this.saveBtn.disabled = !this.ws.glyphs.some((g) => g.ch); };
    this.setName = el('input', { type: 'text', class: 'text', value: 'My letters' });
    this.saveBtn = el('button', { class: 'btn primary wide big', disabled: true }, 'Save letter set');
    this.saveBtn.addEventListener('click', busy(this.saveBtn, () => this.saveSet()));
    side.append(
      el('div', { class: 'panel-block' },
        el('h3', {}, '1 · Remove the background'),
        el('div', { class: 'row' }, this.swatch,
          el('button', { class: 'btn small', onclick: () => { toast('Click the background in the picture.'); this.ws.stage.startPick((rgb) => { this.bgColour = rgb; this.ws.detect(); }); } }, 'Pick colour'),
          el('button', { class: 'btn small ghost', onclick: () => { this.bgColour = null; this.ws.detect(); } }, 'Auto')),
        slider('Tolerance', 0, 160, 1, 40, (v) => { this.tolerance = v; }, () => this.ws.detect(), 'How different a colour can be and still count as background'),
        slider('Soft edges', 0, 160, 1, 40, (v) => { this.softness = v; }, () => this.ws.detect(), 'Width of the fade between letter and background'),
        el('label', { class: 'check' }, this.flood, 'Only remove background connected to the edges (keeps holes inside letters that match the background)')),
      this.ws.settings,
      el('div', { class: 'panel-block' },
        el('h3', {}, '4 · Save'),
        el('label', { class: 'block' }, 'Set name', this.setName),
        this.saveBtn));
  }

  showEditor() {
    this.editorPane.classList.add('active');
    this.composerPane.classList.remove('active');
    this.setList.querySelectorAll('.set-item').forEach((n) => n.classList.remove('on'));
    requestAnimationFrame(() => this.ws.stage.resize());
  }

  async saveSet() {
    const cut = this.ws.cutouts().filter((c) => c.ch);
    if (!cut.length) { toast('Name the letters first.'); return; }
    const chars = this.ws.glyphs.map((g) => g.ch);
    const m = sheetMetrics(this.ws.glyphs, chars);
    const set = { id: null, name: this.setName.value.trim() || 'My letters', created: Date.now(), capHeight: m.capHeight, gap: Math.round(m.capHeight * 0.06) - 2, glyphs: {} }; // sheet letters are spread out, so start snug
    for (const c of cut) {
      if (set.glyphs[c.ch]) continue; // first drawing of a character wins
      const i = this.ws.glyphs.indexOf(c.glyph);
      const cv = document.createElement('canvas'); cv.width = c.image.width; cv.height = c.image.height;
      cv.getContext('2d').putImageData(new ImageData(c.image.data, c.image.width, c.image.height), 0, 0);
      const extraBelow = (c.image.oy + c.image.height) - c.glyph.y1;
      set.glyphs[c.ch] = { png: cv.toDataURL('image/png'), width: c.image.width, height: c.image.height, descent: m.per[i].descent + extraBelow };
    }
    set.thumb = await thumbFor(set);
    const id = await window.gw.sets.save(set);
    toast(`Saved "${set.name}" with ${Object.keys(set.glyphs).length} letters.`);
    await this.refreshSets();
    await this.openSet(id);
  }

  async refreshSets() {
    this.sets = await window.gw.sets.list();
    this.setList.innerHTML = '';
    if (!this.sets.length) this.setList.appendChild(el('div', { class: 'muted small' }, 'No sets yet. Make one from a picture of your drawn alphabet.'));
    for (const s of this.sets) {
      this.setList.appendChild(el('div', { class: 'set-item' + (this.current?.id === s.id ? ' on' : ''), 'data-id': s.id, onclick: () => this.openSet(s.id) },
        s.thumb ? el('img', { src: s.thumb }) : null,
        el('div', { class: 'set-name' }, s.name),
        el('div', { class: 'muted small' }, `${s.count} letters`),
        el('button', { class: 'btn icon ghost small del', title: 'Delete this set', onclick: async (e) => {
          e.stopPropagation();
          if (!confirm(`Delete the letter set "${s.name}"? This can't be undone.`)) return;
          await window.gw.sets.remove(s.id);
          if (this.current?.id === s.id) this.current = null;
          await this.refreshSets();
        } }, '✕')));
    }
  }

  // ---------- composer ----------
  _buildComposer() {
    this.text = el('textarea', { class: 'text compose-text', rows: 3, oninput: () => this.render() }, 'Glyphwave\nSynthwave 1986');
    this.opts = { scale: 1, tracking: 0, wordSpace: 0.45, lineHeight: 1.5 };
    this.align = el('select', { onchange: () => this.render() }, el('option', { value: 'left' }, 'Left'), el('option', { value: 'center', selected: true }, 'Centre'), el('option', { value: 'right' }, 'Right'));
    this.caseFallback = el('input', { type: 'checkbox', checked: true, onchange: () => this.render() });
    this.tintOn = el('input', { type: 'checkbox', onchange: () => this.render() });
    this.tint = el('input', { type: 'color', value: '#38e1ff', oninput: () => this.render() });
    this.glowOn = el('input', { type: 'checkbox', onchange: () => this.render() });
    this.glow = el('input', { type: 'color', value: '#ff4fd8', oninput: () => this.render() });
    this.glowSize = 12;
    this.smoothOn = el('input', { type: 'checkbox', checked: localStorage.getItem('gw.smoothEdges') !== '0',
      onchange: () => { localStorage.setItem('gw.smoothEdges', this.smoothOn.checked ? '1' : '0'); this.render(); } });
    this.exportScale = el('select', {}, el('option', { value: '1' }, 'Actual size'), el('option', { value: '2' }, '2× bigger'), el('option', { value: '4' }, '4× bigger'), el('option', { value: '8' }, '8× bigger'), el('option', { value: '0.5' }, 'Half size'));
    this.bg = el('select', { onchange: () => { this.previewWrap.dataset.bg = this.bg.value; } },
      el('option', { value: 'checker' }, 'Checkerboard'), el('option', { value: 'dark' }, 'Dark'), el('option', { value: 'light' }, 'Light'));
    this.canvas = el('canvas', { class: 'compose-canvas' });
    this.previewWrap = el('div', { class: 'compose-preview', 'data-bg': 'checker' }, this.canvas);
    this.info = el('div', { class: 'muted small' });
    this.title = el('h2', { class: 'set-title' }, '');
    const saveBtn = el('button', { class: 'btn primary big' }, 'Save PNG');
    saveBtn.addEventListener('click', busy(saveBtn, () => this.savePng()));
    const r = (k, label, min, max, step) => slider(label, min, max, step, this.opts[k], (v) => { this.opts[k] = v; }, () => {}, '');
    const controls = el('div', { class: 'compose-controls' },
      r('scale', 'Size', 0.2, 5, 0.05), r('tracking', 'Letter spacing', -80, 120, 1), r('wordSpace', 'Word spacing', 0.1, 1.5, 0.01), r('lineHeight', 'Line height', 0.8, 3, 0.05),
      el('label', {}, 'Align ', this.align),
      el('label', { class: 'check', title: 'Redraws the edges of your letters cleanly at any size, keeping their colours, outlines and glow' }, this.smoothOn, 'Smooth edges when scaling'),
      el('label', { class: 'check' }, this.caseFallback, 'Use the other case when a letter is missing'),
      el('label', { class: 'check' }, this.tintOn, 'Recolour', this.tint),
      el('label', { class: 'check' }, this.glowOn, 'Neon glow', this.glow),
      el('label', {}, 'Preview on ', this.bg));
    controls.querySelectorAll('input[type=range]').forEach((n) => {
      n.addEventListener('input', () => this.render(true));
      n.addEventListener('change', () => this.render());
    });
    this.composerPane.append(
      el('div', { class: 'compose-head' }, this.title,
        el('div', { class: 'row' },
          el('button', { class: 'btn ghost small', onclick: () => this.showEditor() }, 'New set'))),
      this.text, controls, this.previewWrap,
      el('div', { class: 'row' }, el('label', {}, 'Export ', this.exportScale), saveBtn, this.info));
  }

  async openSet(id) {
    const s = await window.gw.sets.load(id);
    const images = {};
    await Promise.all(Object.entries(s.glyphs).map(async ([ch, g]) => { images[ch] = await loadImageFromData(g.png); }));
    this.current = { ...s, images };
    this.preps = {}; this.glyphCache = new Map();
    this.title.textContent = s.name;
    this.editorPane.classList.remove('active');
    this.composerPane.classList.add('active');
    this.setList.querySelectorAll('.set-item').forEach((n) => n.classList.toggle('on', n.dataset.id === id));
    this.render();
  }

  layout(scale) {
    const s = this.current;
    return layoutText(s, this.text.value, { ...this.opts, scale, align: this.align.value, fallbackCase: this.caseFallback.checked, padding: Math.round(s.capHeight * scale * (this.glowOn.checked ? 0.6 : 0.25)) });
  }

  // A letter prepared for smooth scaling (worked out once per letter, on first use).
  prep(ch) {
    if (!this.preps[ch]) {
      const img = this.current.images[ch];
      const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
      const c = cv.getContext('2d'); c.drawImage(img, 0, 0);
      const id = c.getImageData(0, 0, cv.width, cv.height);
      this.preps[ch] = prepareGlyph({ data: id.data, width: id.width, height: id.height });
    }
    return this.preps[ch];
  }

  // The letter drawn smoothly at an exact pixel size, kept for reuse.
  smoothGlyph(ch, w, h) {
    const key = ch + '|' + w + 'x' + h;
    let cv = this.glyphCache.get(key);
    if (!cv) {
      const g = renderGlyph(this.prep(ch), w, h);
      cv = document.createElement('canvas'); cv.width = g.width; cv.height = g.height;
      cv.getContext('2d').putImageData(new ImageData(g.data, g.width, g.height), 0, 0);
      if (this.glyphCache.size > 300) this.glyphCache.delete(this.glyphCache.keys().next().value);
      this.glyphCache.set(key, cv);
    }
    return cv;
  }

  // Draw the text at a given scale onto a canvas, transparent background.
  // fast: plain scaling (used while a slider is moving).
  paint(canvas, scale, fast = false) {
    const s = this.current;
    const lay = this.layout(scale);
    canvas.width = lay.width; canvas.height = lay.height;
    const c = canvas.getContext('2d');
    c.clearRect(0, 0, lay.width, lay.height);
    const layer = document.createElement('canvas'); layer.width = lay.width; layer.height = lay.height;
    const lc = layer.getContext('2d');
    lc.imageSmoothingQuality = 'high';
    const smooth = this.smoothOn.checked && !fast;
    for (const it of lay.items) {
      const img = s.images[it.ch]; if (!img) continue;
      if (smooth) {
        const w = Math.max(1, Math.round(it.w)), h = Math.max(1, Math.round(it.h));
        lc.drawImage(this.smoothGlyph(it.ch, w, h), Math.round(it.x), Math.round(it.y));
      } else lc.drawImage(img, it.x, it.y, it.w, it.h);
    }
    if (this.tintOn.checked) { lc.globalCompositeOperation = 'source-in'; lc.fillStyle = this.tint.value; lc.fillRect(0, 0, lay.width, lay.height); lc.globalCompositeOperation = 'source-over'; }
    if (this.glowOn.checked) {
      c.save(); c.shadowColor = this.glow.value; c.shadowBlur = this.glowSize * scale * (s.capHeight / 60);
      c.drawImage(layer, 0, 0); c.drawImage(layer, 0, 0); c.restore();
    }
    c.drawImage(layer, 0, 0);
    return lay;
  }

  render(fast = false) {
    if (!this.current) return;
    clearTimeout(this._smoothTimer);
    // while a slider moves, draw quickly, then draw smoothly once it stops
    if (fast && this.smoothOn.checked) this._smoothTimer = setTimeout(() => this.render(), 180);
    const lay = this.paint(this.canvas, this.opts.scale, fast);
    const missing = [...new Set([...this.text.value].filter((ch) => !/\s/.test(ch) && !this.current.glyphs[ch] && !(this.caseFallback.checked && (this.current.glyphs[ch.toLowerCase()] || this.current.glyphs[ch.toUpperCase()]))))];
    this.info.textContent = `${lay.width} × ${lay.height} px` + (missing.length ? ` · not in this set: ${missing.join(' ')}` : '');
  }

  async savePng() {
    if (!this.current) return;
    let scale = this.opts.scale * +this.exportScale.value;
    // pictures bigger than about 16,000 pixels on a side can't be made, so cap the size
    const probe = this.layout(scale);
    const big = Math.max(probe.width, probe.height);
    if (big > 16000) { scale *= 16000 / big; toast('That would be too big to save, so it was made as large as possible.'); }
    await new Promise((r) => setTimeout(r, 30)); // let the button show it's working
    const cv = document.createElement('canvas');
    const keep = this.glyphCache; this.glyphCache = new Map(); // big letters aren't kept after saving
    try { this.paint(cv, scale); } finally { this.glyphCache = keep; }
    const bytes = await canvasToPngBytes(cv);
    const name = (this.text.value.split('\n')[0] || 'glyphwave').replace(/[^A-Za-z0-9 _-]+/g, '').trim().slice(0, 40) || 'glyphwave';
    const p = await window.gw.save({ defaultName: name + '.png', filters: [{ name: 'PNG image', extensions: ['png'] }], data: bytes });
    if (p) toast('Saved ' + p);
  }
}

async function thumbFor(set) {
  const keys = Object.keys(set.glyphs);
  const chars = [...keys.filter((k) => /[A-Za-z]/.test(k)), ...keys.filter((k) => !/[A-Za-z]/.test(k))].slice(0, 4);
  const cv = document.createElement('canvas'); cv.width = 120; cv.height = 40;
  const c = cv.getContext('2d');
  let x = 4;
  for (const ch of chars) {
    const g = set.glyphs[ch];
    const img = await loadImageFromData(g.png);
    const sc = 30 / Math.max(g.height, 1);
    c.drawImage(img, x, 5, g.width * sc, g.height * sc);
    x += g.width * sc + 3;
    if (x > 116) break;
  }
  return cv.toDataURL('image/png');
}
