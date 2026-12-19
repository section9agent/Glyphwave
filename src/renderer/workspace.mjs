// Letter workspace: picture + selection + found letters + the strip where you name each letter.
// Used by Identify and Font Maker (mode 'ink') and by Lettering (mode 'alpha').
import { Stage } from './stage.mjs';
import { detectGlyphs, glyphQuery, fitGlyphsToText, labelsFromText, bestCut } from '../core/detect.mjs';
import { glyphCrop, mergeTwo, splitGlyphAt, orderReading, inClip } from '../core/components.mjs';
import { removeBackground, findSheetGlyphs, findGridSheet, cutGlyph, guessBackground } from '../core/lettering.mjs';
import { orderByGrid } from '../core/grid.mjs';
import { connectedComponents } from '../core/components.mjs';
import { makeGray } from '../core/raster.mjs';
import { loadTemplates, readSheetLabels } from '../core/labelocr.mjs';
import { lettersFromFileNames, markDuplicates } from '../core/letternames.mjs';
import { composeLetterSheet } from '../core/lettersheet.mjs';
import { el, toast, loadImageFromData, fileDropTarget, modal } from './ui.mjs';

export class LetterWorkspace {
  constructor(host, { mode = 'ink', textLabel = 'Text in the picture', textPlaceholder = 'Type exactly what the picture says', defaultText = '' } = {}) {
    this.mode = mode;
    this.defaultText = defaultText;
    this.textFromLabels = null;
    this.readLabels = localStorage.getItem('gw.readLabels') !== '0';
    this.glyphs = [];
    this.det = null;
    this.onChange = null;
    this.selected = new Set();

    const toolbar = el('div', { class: 'ws-toolbar' },
      el('button', { class: 'btn primary', onclick: () => this.open() }, 'Open image'),
      el('button', { class: 'btn', onclick: () => this.paste(), title: 'Paste an image you copied' }, 'Paste'),
      el('button', { class: 'btn', onclick: () => this.importMenu(), title: 'Bring in a zip or a folder with one picture per letter' }, 'Import letters'),
      el('button', { class: 'btn ghost', onclick: () => this.stage.fit() }, 'Fit'),
      el('label', { class: 'inline' }, 'Straighten',
        this.angleInput = el('input', { type: 'range', min: -20, max: 20, step: 0.5, value: 0, oninput: () => { this.angleOut.textContent = this.angleInput.value + '°'; }, onchange: () => { this.importInfo = null; this.stage.setAngle(+this.angleInput.value); } }),
        this.angleOut = el('span', { class: 'mono small' }, '0°')),
      el('span', { class: 'hint' }, 'Drag a box around the letters · scroll to zoom · right-drag to move · double-click for the whole picture'),
    );
    const stageHost = el('div', { class: 'stage-host' });
    this.empty = el('div', { class: 'stage-empty' },
      el('div', { class: 'big' }, mode === 'alpha' ? 'Open a picture of your drawn alphabet' : 'Open a picture with some text in it'),
      el('div', {}, 'or drop an image file here, or paste one with Ctrl+V'),
      el('div', {}, 'Have one picture per letter? Drop the zip or folder here, or use Import letters.'));
    stageHost.appendChild(this.empty);
    this.strip = el('div', { class: 'strip' });
    this.stripInfo = el('div', { class: 'strip-info' }, 'No letters yet.');
    host.append(toolbar, stageHost, el('div', { class: 'strip-wrap' }, this.stripInfo, this.strip));
    this.stage = new Stage(stageHost, { checker: mode === 'alpha' });
    this.stage.onSelection = () => { this.glyphs = []; this.det = null; this._renderStrip(); if (this.autoDetect) this.detect(); };
    this.stage.onGlyphClick = (i, { shift }) => this._select(i, shift);
    this.stage.onSplit = (x) => this._splitAt(x);
    this.stage.onBoxEdit = (i, box) => this._setBox(i, box);
    this.stage.onBoxDraw = (box) => this._addBox(box);
    fileDropTarget(stageHost, (img, name) => this.setImage(img, name), (p, name) => this.importFrom(p, name));

    // detection settings (placed by the view)
    this.textInput = el('input', { type: 'text', class: 'text', placeholder: textPlaceholder, value: defaultText,
      onkeydown: (e) => { if (e.key === 'Enter') this.applyText(); } });
    this.settings = el('div', { class: 'panel-block' },
      el('h3', {}, mode === 'alpha' ? '2 · Find the letters' : '1 · Find the letters'),
      mode === 'ink' ? el('div', { class: 'row' },
        el('label', {}, 'Text colour', this.polarity = el('select', { onchange: () => this.detect() },
          el('option', { value: 'auto' }, 'Auto'), el('option', { value: 'dark' }, 'Dark text on light'), el('option', { value: 'light' }, 'Light text on dark')))) : null,
      mode === 'ink' ? el('div', { class: 'row' },
        el('label', { title: 'Character maps with ruled cells work best on Grid with lines' }, 'Layout', this.layoutSel = el('select', { onchange: () => this.detect() },
          el('option', { value: 'auto' }, 'Auto'), el('option', { value: 'loose' }, 'Loose letters'), el('option', { value: 'grid' }, 'Grid with lines')))) : null,
      mode === 'ink' ? slider('Ink amount', -0.25, 0.25, 0.01, 0, (v) => { this.inkAmount = v; }, () => this.detect(), 'More or fewer pixels count as letter') : null,
      mode === 'ink' ? slider('Keep faint strokes', 0, 0.6, 0.05, 0.15, (v) => { this.weak = v; }, () => this.detect(), 'Higher keeps thin hairlines attached') : null,
      mode === 'alpha' ? el('div', { class: 'row' },
        el('label', {}, 'Split by', this.splitMode = el('select', { onchange: () => { this.gridRow.style.display = this.splitMode.value === 'grid' ? '' : 'none'; this.detect(); } },
          el('option', { value: 'auto' }, 'Auto'), el('option', { value: 'shapes' }, 'Separate shapes'), el('option', { value: 'lines' }, 'Grid with lines'), el('option', { value: 'grid' }, 'Even grid (rows × columns)')))) : null,
      mode === 'alpha' ? (this.gridRow = el('div', { class: 'row', style: 'display:none' },
        el('label', {}, 'Rows', this.rowsIn = el('input', { type: 'number', min: 1, max: 30, value: 5, class: 'num', onchange: () => this.detect() })),
        el('label', {}, 'Columns', this.colsIn = el('input', { type: 'number', min: 1, max: 40, value: 13, class: 'num', onchange: () => this.detect() })))) : null,
      el('label', { class: 'check', title: 'On a character map that prints the name or number of each letter in its cell, read those and name the letters for you' },
        this.readLabelsBox = el('input', { type: 'checkbox', checked: this.readLabels, onchange: () => { this.readLabels = this.readLabelsBox.checked; localStorage.setItem('gw.readLabels', this.readLabels ? '1' : '0'); this.detect(); } }),
        ' Read the labels on a grid sheet'),
      el('div', { class: 'row' }, el('button', { class: 'btn primary wide', onclick: () => this.detect() }, 'Find letters')),
      el('h3', {}, mode === 'alpha' ? '3 · Name the letters' : '2 · Tell me the letters'),
      el('label', { class: 'block' }, textLabel, this.textInput),
      el('div', { class: 'row' },
        el('button', { class: 'btn', onclick: () => this.applyText() }, mode === 'alpha' ? 'Apply order' : 'Apply text'),
        mode === 'ink' ? el('button', { class: 'btn', onclick: () => this.guess(), title: 'Fill in unnamed letters by comparing with known fonts' }, 'Guess letters') : null,
        el('button', { class: 'btn ghost', onclick: () => { this.glyphs.forEach((g) => { g.ch = null; }); this._changed(); } }, 'Clear names')),
      el('div', { class: 'small muted' }, mode === 'alpha'
        ? 'Type the letters in the order they appear (left to right, top to bottom). You can also click any letter below and type its name.'
        : 'Typing the text fixes letters that touch or are broken, then names them in order. You can also click a letter below and type its character. For joined script letters, one box can hold several characters.'),
      el('h3', {}, 'Fix the boxes'),
      el('div', { class: 'row wrap' },
        el('button', { class: 'btn small', onclick: () => this.mergeSelected(), title: 'Join the selected boxes into one letter' }, 'Merge'),
        el('button', { class: 'btn small', onclick: () => this.splitSelected(false), title: 'Cut the selected box in two at the thinnest point' }, 'Split'),
        el('button', { class: 'btn small', onclick: () => this.splitSelected(true), title: 'Click on the picture where the cut should go' }, 'Split here…'),
        el('button', { class: 'btn small danger', onclick: () => this.deleteSelected() }, 'Remove')),
      el('div', { class: 'row wrap' },
        this.drawBtn = el('button', { class: 'btn small', onclick: () => this.toggleDraw(), title: 'Drag on the picture to add a box around a letter that was missed' }, 'Draw a box'),
        el('button', { class: 'btn small ghost', onclick: () => this.resetSelected(), title: 'Go back to the box that was found automatically' }, 'Reset box')),
      el('div', { class: 'small muted' }, 'Click a box to select it (Shift-click for more). Drag a selected box to move it, or drag its edges and corners to resize it. Arrow keys nudge it, Shift+arrows grow it, Delete removes it.'),
    );
    this.inkAmount = 0; this.weak = 0.15;
    window.addEventListener('keydown', (e) => this._key(e));
    window.addEventListener('paste', (e) => {
      if (!host.closest('.view.active')) return;
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
      if (item) { const f = item.getAsFile(); const r = new FileReader(); r.onload = async () => this.setImage(await loadImageFromData(r.result), 'pasted image'); r.readAsDataURL(f); }
    });
  }

  async open() {
    const r = await window.gw.openImage();
    if (!r) return;
    this.setImage(await loadImageFromData(r.dataUrl), r.name);
  }

  async paste() {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find((t) => t.startsWith('image/'));
        if (type) {
          const blob = await it.getType(type);
          const url = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
          this.setImage(await loadImageFromData(url), 'pasted image');
          return;
        }
      }
      toast('There is no picture on the clipboard.');
    } catch { toast('Use Ctrl+V to paste a picture.'); }
  }

  setImage(img, name = '') {
    this.importInfo = this._pendingImport || null;
    this._pendingImport = null;
    this.empty.style.display = 'none';
    this.imageName = name;
    this.angleInput.value = 0; this.angleOut.textContent = '0°';
    this.stage.setImage(img);
    this.detect();
  }

  hasImage() { return !!this.stage.img; }

  detect() {
    if (!this.stage.img) return;
    const id = this.stage.regionImageData();
    if (!id) return;
    const t0 = performance.now();
    if (this.mode === 'ink') {
      this.det = detectGlyphs(id.data, id.width, id.height, { polarity: this.polarity.value, inkAmount: this.inkAmount, weak: this.weak, layout: this.layoutSel.value });
      this.glyphs = this.det.glyphs.map((g) => ({ ...g, ch: null }));
      this.grid = this.det.grid || null;
      if (this.det.gridMissing) toast('No ruled grid lines found in the box, so letters were found one by one.');
      this.stage.overlayImage = null;
    } else {
      const bg = this.bgOptions ? this.bgOptions() : {};
      const { data, bg: bgCol } = removeBackground(id.data, id.width, id.height, bg);
      this.bgColour = bgCol;
      const mode = this.splitMode.value;
      this.grid = null;
      let sheet = null;
      if (mode === 'auto' || mode === 'lines') {
        sheet = findGridSheet(id.data, data, id.width, id.height);
        if (sheet && mode === 'auto' && sheet.glyphs.length < 2) sheet = null;
        if (!sheet && mode === 'lines') toast('No ruled grid lines found in the box, so letters were found one by one.');
      }
      const cut = new ImageData(data, id.width, id.height);
      this.cutData = cut;
      const oc = document.createElement('canvas'); oc.width = id.width; oc.height = id.height;
      oc.getContext('2d').putImageData(cut, 0, 0);
      this.stage.overlayImage = oc;
      const ink = makeGray(id.width, id.height);
      for (let p = 0; p < ink.data.length; p++) ink.data[p] = data[p * 4 + 3] / 255;
      if (sheet) {
        this.grid = sheet.grid;
        this.det = { width: id.width, height: id.height, mask: sheet.mask, labels: sheet.labels, ink, grid: sheet.grid, lum: sheet.lum, darkText: sheet.darkText, labelMask: sheet.labelMask };
        this.glyphs = sheet.glyphs.map((g) => ({ ...g, ch: null }));
      } else {
        // a det-like record so merge/split tools work on alpha too
        const mask = new Uint8Array(id.width * id.height);
        for (let p = 0; p < mask.length; p++) mask[p] = ink.data[p] >= 0.35 ? 1 : 0;
        const { labels } = connectedComponents(mask, id.width, id.height);
        this.det = { width: id.width, height: id.height, mask, labels, ink };
        const opts = { mode: mode === 'grid' ? 'grid' : 'auto', rows: +this.rowsIn.value, cols: +this.colsIn.value };
        let gl = findSheetGlyphs(data, id.width, id.height, opts);
        if (opts.mode === 'auto') gl = gl.map((g) => ({ ...g, members: membersOf(labels, id.width, g) }));
        else gl = gl.map((g) => ({ ...g, members: membersOf(labels, id.width, g), clipX0: g.cell.x0, clipX1: g.cell.x1, clipY0: g.cell.y0, clipY1: g.cell.y1 }));
        this.glyphs = gl.map((g) => ({ ...g, ch: null }));
      }
    }
    this.lastDetectMs = performance.now() - t0;
    this.selected.clear();
    if (this.importInfo) { this._applyImport(); return; }
    if (this._labelMode()) { this._changed(); this._readSheetLabels(this.det); return; }
    if (this.textInput.value.trim()) this.applyText(true); else this._changed();
  }

  // ---- one picture per letter, from a zip or a folder ----
  importMenu() {
    const close = modal('Import letters', el('div', {},
      el('p', {}, 'Pick a zip or a folder with one picture per letter (PNG, JPG, WebP, GIF or BMP). Glyphwave puts them on one sheet, finds each letter and names it from its file name.'),
      el('p', { class: 'small muted' }, 'File names that work: A.png, a.png, 7.png, A_upper.png, a_lower.png, uppercase_B.png, 0041.png, U+0021.png, exclamation.png, question_mark.png. Folders named upper and lower work too. Names Glyphwave isn\'t sure about are shown in yellow, and letters it can\'t name are left for you.')),
      [{ label: 'A folder', onclick: () => { setTimeout(() => this.importLetters('folder')); } },
        { label: 'A zip file', primary: true, onclick: () => { setTimeout(() => this.importLetters('zip')); } }]);
    return close;
  }

  async importLetters(kind) {
    let r;
    try { r = await window.gw.importLetters(kind); } catch (e) { toast(e.message || String(e)); return; }
    if (r) await this._importSet(r);
  }

  async importFrom(p, name) {
    let r;
    try { r = p ? await window.gw.importLettersFrom(p) : null; } catch (e) { toast(e.message || String(e)); return; }
    if (!r) { toast(`Couldn't open ${name}.`); return; }
    await this._importSet(r);
  }

  async _importSet(r) {
    if (!r.files.length) { toast(`No letter pictures were found in ${r.name}.`); return; }
    const closeMsg = toast(`Reading ${r.files.length} letter pictures…`, 60000);
    try {
      const loaded = [], failed = [];
      for (const f of r.files) {
        try { loaded.push({ img: await loadImageFromData(f.dataUrl), file: f }); } catch { failed.push(f.name); }
      }
      if (!loaded.length) { toast("None of those pictures could be opened."); return; }
      const labels = lettersFromFileNames(loaded.map((o) => o.file.name));
      // folders called upper / lower (or caps / small) say which case a letter is
      loaded.forEach((o, i) => {
        const dirs = o.file.rel.split('/').slice(0, -1).join(' ').toLowerCase();
        const l = labels[i];
        if (!l.ch || !/^[a-z]$/i.test(l.ch) || !dirs) return;
        if (/\b(upper|uppercase|caps?|capitals?|big|majuscules?)\b/.test(dirs)) l.ch = l.ch.toUpperCase();
        else if (/\b(lower|lowercase|small|minuscules?)\b/.test(dirs)) l.ch = l.ch.toLowerCase();
      });
      // check for repeated letters again now that folders may have changed some
      labels.forEach((l) => { if (l.ch && l.strong) l.sure = true; });
      markDuplicates(labels);
      // keep each letter a sensible size: big enough for detail, small enough for one sheet
      const biggest = Math.max(...loaded.map(({ img }) => Math.max(img.naturalWidth, img.naturalHeight)));
      let scale = Math.min(1, 720 / biggest);
      let sheet;
      for (let tries = 0; tries < 4; tries++) {
        const raws = loaded.map(({ img }) => {
          const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          const x = c.getContext('2d', { willReadFrequently: true });
          x.imageSmoothingQuality = 'high';
          x.drawImage(img, 0, 0, w, h);
          return x.getImageData(0, 0, w, h);
        });
        sheet = composeLetterSheet(raws, labels.map((l) => l.ch), { mode: this.mode });
        if (sheet.width <= 12000 && sheet.height <= 12000 && sheet.width * sheet.height <= 60e6) break;
        scale *= Math.sqrt(40e6 / (sheet.width * sheet.height)) * 0.95;
      }
      const cv = document.createElement('canvas'); cv.width = sheet.width; cv.height = sheet.height;
      cv.getContext('2d').putImageData(new ImageData(sheet.data, sheet.width, sheet.height), 0, 0);
      this._pendingImport = { cells: sheet.cells, labels, names: loaded.map((o) => o.file.name), failed, skipped: r.skipped, tooMany: r.tooMany, empty: sheet.empty, source: r.name, cols: sheet.cols };
      this.textInput.value = '';
      this.textFromLabels = null;
      this.setImage(cv, r.name);
    } finally { closeMsg(); }
  }

  // After finding the letters on an imported sheet: one letter per picture, named from its file.
  _applyImport() {
    const info = this.importInfo;
    const sel = this.stage.sel || { x: 0, y: 0 };
    const ox = Math.round(sel.x), oy = Math.round(sel.y);
    const groups = info.cells.map(() => []);
    for (const g of this.glyphs) {
      const cx = (g.x0 + g.x1) / 2 + ox, cy = (g.y0 + g.y1) / 2 + oy;
      const k = info.cells.findIndex((c) => cx >= c.x0 && cx < c.x1 && cy >= c.y0 && cy < c.y1);
      if (k >= 0) groups[k].push(g);
    }
    const out = [];
    groups.forEach((gs, k) => {
      if (!gs.length) return;
      let m = gs[0];
      for (const g of gs.slice(1)) m = mergeTwo(m, g);
      const l = info.labels[k];
      out.push({ ...m, line: Math.floor(k / info.cols), ch: l.ch || null, guessed: !!l.ch && !l.sure, fromFile: info.names[k] });
    });
    this.glyphs = out;
    const names = out.map((g) => g.ch);
    if (names.length && names.every((c) => c && [...c].length === 1)) { this.textFromLabels = names.join(''); this.textInput.value = this.textFromLabels; }
    this._changed();
    if (info.reported) return;
    info.reported = true;
    const named = out.filter((g) => g.ch).length, unsure = out.filter((g) => g.guessed).length;
    const blank = info.cells.length - out.length;
    let msg = `Imported ${out.length} ${out.length === 1 ? 'letter' : 'letters'} from ${info.source} and named ${named} from their file names.`;
    if (unsure) msg += ` ${unsure} ${unsure === 1 ? 'name is' : 'names are'} in yellow, so give ${unsure === 1 ? 'it' : 'them'} a quick check.`;
    if (out.length - named) msg += ` ${out.length - named} still ${out.length - named === 1 ? 'needs' : 'need'} a name.`;
    if (blank) msg += ` ${blank} ${blank === 1 ? 'picture looked' : 'pictures looked'} empty.`;
    if (info.failed.length) msg += ` ${info.failed.length} couldn't be opened.`;
    if (info.tooMany) msg += ' Only the first 400 pictures were used.';
    if (info.skipped) msg += ` ${info.skipped} ${info.skipped === 1 ? 'was' : 'were'} too big to use.`;
    toast(msg, 7000);
  }

  // Read printed labels when there is a grid, the option is on and you haven't typed your own text.
  _labelMode() {
    if (!this.readLabels || !this.grid || !this.det || !this.det.lum || this.glyphs.length < 2) return false;
    const t = this.textInput.value.trim();
    return !t || t === this.defaultText || t === this.textFromLabels;
  }

  async _readSheetLabels(det) {
    let tpl;
    try { tpl = await loadTemplates(); } catch { this._labelFallback(); return; }
    if (det !== this.det) return;
    const closeReading = toast('Reading the labels on the sheet…', 20000);
    await new Promise((r) => setTimeout(r, 40)); // let the message show before the work starts
    if (det !== this.det) { closeReading(); return; }
    this.glyphs.forEach((g) => { g.ch = null; g.guessed = false; g.fromLabel = false; });
    let r;
    try { r = readSheetLabels({ ...det, glyphs: this.glyphs }, tpl); } finally { closeReading(); }
    if (r.named < Math.max(2, this.glyphs.length * 0.5)) {
      this.glyphs.forEach((g) => { g.ch = null; g.fromLabel = false; });
      this._labelFallback();
      return;
    }
    this.glyphs.forEach((g) => { if (g.fromLabel && g.labelConf < 1) g.guessed = true; });
    const names = this.glyphs.map((g) => g.ch);
    if (names.every((c) => c && [...c].length === 1)) { this.textFromLabels = names.join(''); this.textInput.value = this.textFromLabels; }
    this._changed();
    const left = r.total - r.named;
    toast(`Read the labels on the sheet and named ${r.named} of ${r.total} letters.`
      + (r.unsure ? ` ${r.unsure} ${r.unsure === 1 ? 'name is' : 'names are'} in yellow, so give ${r.unsure === 1 ? 'it' : 'them'} a quick check.` : '')
      + (left ? ` ${left} still need a name.` : ''));
  }

  _labelFallback() { if (this.textInput.value.trim()) this.applyText(true); else this._changed(); }

  applyText(quiet = false) {
    const text = this.textInput.value;
    if (!this.det || !this.glyphs.length) { if (!quiet) toast('Find the letters first.'); return; }
    const chars = [...text].filter((c) => !/\s/.test(c));
    if (!chars.length) { this._changed(); return; }
    if (!this.grid && (this.mode === 'ink' || this.splitMode.value === 'auto' || this.splitMode.value === 'shapes')) {
      const before = this.glyphs.length;
      this.glyphs = fitGlyphsToText(this.det, this.glyphs, text).map((g) => ({ ...g }));
      if (!quiet && before !== this.glyphs.length) toast(`Adjusted boxes from ${before} to ${this.glyphs.length} to match your text.`);
    }
    const labels = labelsFromText(this.glyphs, text);
    this.glyphs.forEach((g, i) => { g.ch = labels[i]; });
    this._changed();
  }

  async guess() {
    const todo = this.glyphs.map((g, i) => i).filter((i) => !this.glyphs[i].ch);
    if (!todo.length) { toast('Every letter already has a name.'); return; }
    const q = todo.map((i) => { const x = this.query(this.glyphs[i]); return { sig: x.sig, w: x.w, h: x.h }; });
    try {
      const res = await window.gw.fonts.guess(q);
      // case fix for letters that look the same big and small, using height on the line
      const lineMax = {};
      this.glyphs.forEach((g) => { lineMax[g.line] = Math.max(lineMax[g.line] || 0, g.y1 - g.y0); });
      todo.forEach((gi, k) => {
        let ch = res[k][0]?.ch;
        if (!ch) return;
        const g = this.glyphs[gi];
        if ('cosuvwxzCOSUVWXZ'.includes(ch)) {
          const tall = (g.y1 - g.y0) >= 0.82 * lineMax[g.line];
          ch = tall ? ch.toUpperCase() : ch.toLowerCase();
        }
        g.ch = ch; g.guessed = true;
      });
      this._changed();
      toast('Guessed the unnamed letters. Check them: guesses are shown in yellow.');
    } catch (e) { toast(e.message); }
  }

  query(g) {
    return glyphQuery(this.det, g);
  }

  queries() { return this.glyphs.map((g) => ({ ...this.query(g), ch: g.ch })); }

  samples() {
    return this.glyphs.filter((g) => g.ch).map((g) => ({ ch: g.ch, crop: glyphCrop(this.det.ink, this.det.labels, g, 1), x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, line: g.line, spread: !!this.grid || !!this.importInfo }));
  }

  // RGBA cut-outs for lettering
  cutouts() {
    const d = this.cutData;
    return this.glyphs.map((g) => {
      const c = cutGlyph(d.data, d.width, d.height, g, 1);
      // clear pixels that belong to other shapes, or lie outside the cell / box you drew
      const own = new Set(g.members || []);
      const W = d.width, H = d.height, labels = this.det.labels;
      const near = (ax, ay) => {
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const xx = ax + dx, yy = ay + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const l = labels[yy * W + xx];
          if (l >= 0 && own.has(l)) return true;
        }
        return false;
      };
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const ax = c.ox + x, ay = c.oy + y, i = ay * W + ax;
        const l = labels[i];
        let clear = !inClip(g, ax, ay);
        if (!clear && own.size) clear = l >= 0 ? !own.has(l) : (c.data[(y * c.width + x) * 4 + 3] > 0 && !near(ax, ay));
        if (clear) c.data[(y * c.width + x) * 4 + 3] = 0;
      }
      return { glyph: g, ch: g.ch, image: c };
    });
  }

  _select(i, add) {
    if (i < 0) { if (!add) this.selected.clear(); }
    else if (add) { this.selected.has(i) ? this.selected.delete(i) : this.selected.add(i); }
    else { this.selected = new Set([i]); }
    this.stage.selected = this.selected;
    this._renderStrip();
    this.stage.draw();
    if (i >= 0 && !add) {
      const inp = this.strip.querySelectorAll('input')[i];
      if (inp) { inp.focus(); inp.select(); inp.scrollIntoView({ block: 'nearest', inline: 'center' }); }
    }
  }

  mergeSelected() {
    const ids = [...this.selected].sort((a, b) => a - b);
    if (ids.length < 2) { toast('Select two or more boxes to merge (Shift-click).'); return; }
    let m = this.glyphs[ids[0]];
    for (const i of ids.slice(1)) m = { ...mergeTwo(m, this.glyphs[i]), ch: [m.ch, this.glyphs[i].ch].filter(Boolean).join('') || null };
    this.glyphs = this._order([...this.glyphs.filter((_, i) => !this.selected.has(i)), m]);
    this.selected.clear();
    this._changed();
  }

  splitSelected(manual) {
    const ids = [...this.selected];
    if (ids.length !== 1) { toast('Select one box to split.'); return; }
    if (manual) { toast('Click on the picture where the cut should go.'); this.stage.startSplit(); return; }
    const g = this.glyphs[ids[0]];
    const cut = bestCut(this.det, g);
    if (cut == null) { toast('That box is too narrow to split.'); return; }
    this._splitAt(cut);
  }

  _splitAt(x) {
    const ids = [...this.selected];
    if (ids.length !== 1) return;
    const g = this.glyphs[ids[0]];
    const parts = splitGlyphAt(g, this.det.labels, this.det.width, Math.round(x), this.det.mask);
    if (parts.length < 2) { toast('The cut has to go through the selected box.'); return; }
    const chs = g.ch ? [...g.ch] : [];
    parts[0].ch = chs[0] || null; parts[1].ch = chs.slice(1).join('') || null;
    this.glyphs = this._order([...this.glyphs.filter((_, i) => i !== ids[0]), ...parts]);
    this.selected.clear();
    this._changed();
  }

  _order(glyphs) { return this.grid ? orderByGrid(this.grid, glyphs) : orderReading(glyphs); }

  // A box you drew or adjusted: the letter is whatever ink lies inside it.
  _boxGlyph(box, base = {}) {
    const W = this.det.width, labels = this.det.labels, mask = this.det.mask;
    const members = new Set();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0;
    for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
      const i = y * W + x;
      if (!mask[i] || labels[i] < 0) continue;
      members.add(labels[i]); area++;
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x + 1 > x1) x1 = x + 1; if (y + 1 > y1) y1 = y + 1;
    }
    const tight = area ? { x0, y0, x1, y1 } : { ...box };
    const { cell, row, col, ...rest } = base;
    return { ...rest, ...tight, area, members: [...members], box: { ...box }, _k: ++keySeq,
      clipX0: box.x0, clipX1: box.x1, clipY0: box.y0, clipY1: box.y1, manual: true, auto: base.manual ? base.auto : stripBox(base) };
  }

  _setBox(i, box) {
    if (!this.det || !this.glyphs[i]) return;
    const g = this._boxGlyph(box, this.glyphs[i]);
    if (!g.area) toast('That box has no ink in it yet. Move it over a letter.');
    this.glyphs[i] = g;
    this.glyphs = this._order(this.glyphs);
    this.selected = new Set([this.glyphs.findIndex((x) => x._k === g._k)]);
    this._changed();
  }

  _addBox(box) {
    if (!this.det) { toast('Open a picture first.'); return; }
    const g = this._boxGlyph(box, { id: 900000 + Math.floor(Math.random() * 99999), ch: null, manual: true });
    if (!g.area) { toast('There is no ink inside that box.'); return; }
    this.glyphs = this._order([...this.glyphs, g]);
    this.selected = new Set([this.glyphs.findIndex((x) => x._k === g._k)]);
    this._changed();
  }

  toggleDraw(on = !this.stage.boxDrawMode) {
    if (on && !this.det) { toast('Open a picture first.'); return; }
    this.stage.startBoxDraw(on);
    this.drawBtn.classList.toggle('on', on);
    this.drawBtn.textContent = on ? 'Drawing boxes (Esc to stop)' : 'Draw a box';
    if (on) toast('Drag around each letter that was missed. Press Esc or the button again when you are done.');
  }

  resetSelected() {
    const ids = [...this.selected].filter((i) => this.glyphs[i]?.auto);
    if (!ids.length) { toast('Select a box you changed to put it back.'); return; }
    for (const i of ids) { const g = this.glyphs[i]; this.glyphs[i] = { ...g.auto, ch: g.ch }; }
    this.glyphs = this._order(this.glyphs);
    this.selected.clear();
    this._changed();
  }

  _key(e) {
    if (!this.stage.img || !this.stage.host.closest('.view.active')) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.key === 'Escape' && this.stage.boxDrawMode) { this.toggleDraw(false); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected.size) { e.preventDefault(); this.deleteSelected(); return; }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (dir && this.selected.size === 1) {
      e.preventDefault();
      const i = [...this.selected][0], g = this.glyphs[i];
      const b = { ...this.stage.boxOf(g) };
      if (e.shiftKey) { if (dir[0] < 0) b.x0--; if (dir[0] > 0) b.x1++; if (dir[1] < 0) b.y0--; if (dir[1] > 0) b.y1++; }
      else { b.x0 += dir[0]; b.x1 += dir[0]; b.y0 += dir[1]; b.y1 += dir[1]; }
      this._setBox(i, this.stage._clampBox(b));
    }
  }

  deleteSelected() {
    if (!this.selected.size) { toast('Select the boxes to remove.'); return; }
    this.glyphs = this.glyphs.filter((_, i) => !this.selected.has(i));
    this.selected.clear();
    this._changed();
  }

  _changed() {
    this.stage.glyphs = this.glyphs;
    this.stage.selected = this.selected;
    this.stage.draw();
    this._renderStrip();
    this.onChange && this.onChange();
  }

  _renderStrip() {
    this.strip.innerHTML = '';
    const named = this.glyphs.filter((g) => g.ch).length;
    this.stripInfo.textContent = this.glyphs.length
      ? `${this.glyphs.length} letters found · ${named} named${this.glyphs.length - named ? ` · ${this.glyphs.length - named} still need a name` : ''}`
      : (this.stage.img ? 'No letters found in the box. Try a different box, text colour or ink amount.' : 'No letters yet.');
    this.glyphs.forEach((g, i) => {
      const thumb = document.createElement('canvas');
      this._thumb(thumb, g);
      const inp = el('input', { type: 'text', value: g.ch || '', maxlength: 24, class: 'glyph-name' + (g.guessed ? ' guessed' : ''),
        oninput: () => { g.ch = inp.value.trim() ? inp.value.trim() : null; g.guessed = false; inp.classList.remove('guessed'); this.stage.draw(); this.onChange && this.onChange(); },
        onkeydown: (e) => {
          if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) {
            e.preventDefault();
            const next = this.strip.querySelectorAll('input')[i + 1];
            if (next) { this._select(i + 1, false); }
          }
        },
        onfocus: () => { if (!this.selected.has(i) || this.selected.size > 1) { this.selected = new Set([i]); this.stage.selected = this.selected; this.stage.draw(); this.strip.querySelectorAll('.glyph-card').forEach((c, k) => c.classList.toggle('on', k === i)); } },
      });
      const card = el('div', { class: 'glyph-card' + (this.selected.has(i) ? ' on' : '') + (g.ch ? '' : ' unnamed'),
        onclick: (e) => { if (e.target !== inp) this._select(i, e.shiftKey || e.ctrlKey || e.metaKey); } },
      el('div', { class: 'glyph-num' }, String(i + 1)), thumb, inp);
      this.strip.appendChild(card);
    });
  }

  _thumb(canvas, g) {
    const S = 64;
    canvas.width = S; canvas.height = S;
    const c = canvas.getContext('2d');
    let src;
    if (this.mode === 'ink') {
      const crop = glyphCrop(this.det.ink, this.det.labels, g, 1);
      src = document.createElement('canvas'); src.width = crop.width; src.height = crop.height;
      const id = new ImageData(crop.width, crop.height);
      for (let i = 0; i < crop.data.length; i++) { id.data[i * 4] = 230; id.data[i * 4 + 1] = 245; id.data[i * 4 + 2] = 255; id.data[i * 4 + 3] = Math.min(255, crop.data[i] * 255); }
      src.getContext('2d').putImageData(id, 0, 0);
    } else {
      const cut = this.cutouts.call({ cutData: this.cutData, glyphs: [g], det: this.det })[0].image;
      src = document.createElement('canvas'); src.width = cut.width; src.height = cut.height;
      src.getContext('2d').putImageData(new ImageData(cut.data, cut.width, cut.height), 0, 0);
    }
    const sc = Math.min((S - 8) / src.width, (S - 8) / src.height, 4);
    c.imageSmoothingQuality = 'high';
    c.drawImage(src, (S - src.width * sc) / 2, (S - src.height * sc) / 2, src.width * sc, src.height * sc);
  }
}

let keySeq = 0;
function stripBox(g) { const { box, manual, auto, ch, guessed, _k, ...rest } = g; return rest; }

function membersOf(labels, width, g) {
  const s = new Set();
  for (let y = g.y0; y < g.y1; y++) for (let x = g.x0; x < g.x1; x++) { const l = labels[y * width + x]; if (l >= 0) s.add(l); }
  return [...s];
}

export function slider(label, min, max, step, value, onInput, onChange, title = '') {
  const out = el('span', { class: 'mono small' }, String(value));
  const inp = el('input', { type: 'range', min, max, step, value, title,
    oninput: () => { out.textContent = (+inp.value).toFixed(step < 1 ? 2 : 0); onInput && onInput(+inp.value); },
    onchange: () => onChange && onChange(+inp.value) });
  onInput && onInput(value);
  return el('label', { class: 'slider', title }, el('span', {}, label), inp, out);
}

export { guessBackground };
