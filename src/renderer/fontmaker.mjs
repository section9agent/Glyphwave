// Screen 2: "Make a font from my letters"
import { LetterWorkspace } from './workspace.mjs';
import { el, toast, busy, modal } from './ui.mjs';
import { generateFont } from '../core/fontgen.mjs';
import { parseFontBuffer } from '../core/fontIndex.mjs';
import { matchPercent } from './identify.mjs';

// Fonts whose letters can't be reshaped convincingly (pixel, multi-line, blackletter, all-caps styles).
// They are skipped when the template is picked automatically, but can still be chosen by hand.
const HARD_TEMPLATES = /^(Press Start 2P|Silkscreen|VT323|Monoton|Faster One|Creepster|UnifrakturMaguntia|Neonderthaw|Major Mono Display|Six Caps|Amatic SC|Bungee|Tilt Neon|Luckiest Guy|Bangers|Bebas Neue|Staatliches|Black Ops One|Cinzel|Anton)$/;

const SOURCE_COLOURS = { yours: '#38e1ff', derived: '#b48cff', template: '#ff4fd8' };

export class FontMakerView {
  constructor(root, app) {
    this.app = app;
    this.template = null; // summary record from the font list
    this.candidates = [];
    this.result = null;
    const main = el('div', { class: 'view-main' });
    const side = el('aside', { class: 'side' });
    root.append(main, side);
    this.ws = new LetterWorkspace(main, { mode: 'ink', textLabel: 'Text in the picture' });
    this.ws.onChange = () => this._updateState();
    side.appendChild(this.ws.settings);

    this.tplSelect = el('select', { class: 'wide', onchange: () => this._pickFromSelect() }, el('option', { value: '' }, 'Pick automatically (closest match)'));
    this.matchWeight = el('input', { type: 'checkbox', checked: true });
    this.matchSlant = el('input', { type: 'checkbox', checked: true });
    this.borrowOwn = el('input', { type: 'checkbox', checked: true });
    this.family = el('input', { type: 'text', class: 'text', value: 'My Glyphwave Font' });
    this.style = el('input', { type: 'text', class: 'text', value: 'Regular' });
    this.buildBtn = el('button', { class: 'btn primary wide big', disabled: true }, 'Make my font');
    this.buildBtn.addEventListener('click', busy(this.buildBtn, () => this.build()));
    this.findBtn = el('button', { class: 'btn small' }, 'Find similar fonts');
    this.findBtn.addEventListener('click', busy(this.findBtn, () => this.findCandidates(true)));
    side.appendChild(el('div', { class: 'panel-block' },
      el('h3', {}, '3 · Fill in the missing letters'),
      el('div', { class: 'small muted' }, 'Letters you drew are traced as they are. Letters you didn\'t draw are borrowed from a similar font and adjusted to your height, width, weight and slant.'),
      el('label', { class: 'block' }, 'Font to borrow missing letters from', this.tplSelect),
      el('div', { class: 'row' },
        this.findBtn,
        el('button', { class: 'btn small ghost', onclick: () => this.browseFonts() }, 'Choose any font…')),
      el('label', { class: 'check' }, this.matchWeight, 'Match the thickness of my letters'),
      el('label', { class: 'check' }, this.matchSlant, 'Match the slant of my letters'),
      el('label', { class: 'check' }, this.borrowOwn, 'Reuse my letters where it works (b from d, p from q, u from n…)'),
      el('h3', {}, '4 · Name and make it'),
      el('div', { class: 'row two' }, el('label', { class: 'block' }, 'Font name', this.family), el('label', { class: 'block' }, 'Style', this.style)),
      this.buildBtn));
    this.out = el('div', { class: 'panel-block grow fm-out' }, el('div', { class: 'muted small' }, 'Your finished font shows up here.'));
    side.appendChild(this.out);
  }

  setTemplate(rec) {
    this.template = rec;
    if (![...this.tplSelect.options].some((o) => o.value === String(rec.id))) this.tplSelect.appendChild(el('option', { value: String(rec.id) }, `${rec.fullName || rec.family}`));
    this.tplSelect.value = String(rec.id);
  }

  _pickFromSelect() {
    const v = this.tplSelect.value;
    if (!v) { this.template = null; return; }
    const rec = this.candidates.find((c) => String(c.id) === v) || (this.app.fontList || []).find((c) => String(c.id) === v);
    if (rec) this.template = rec;
  }

  _updateState() {
    const named = this.ws.glyphs.filter((g) => g.ch && [...g.ch].length === 1).length;
    this.buildBtn.disabled = named < 1;
  }

  async findCandidates(show) {
    const q = this.ws.queries().filter((x) => x.ch).map(({ sig, w, h, stroke, ch, crop }) => ({ sig, w, h, stroke, ch, crop }));
    if (!q.length) { toast('Name some letters first.'); return []; }
    if (!this.app.fontsReady) { toast('The font list is still being built.'); return []; }
    // templates must have all the letters, so only consider fonts with a full Latin alphabet
    const res = await window.gw.fonts.rank(q, { limit: 40 });
    this.candidates = res.filter((r) => !HARD_TEMPLATES.test(r.family || '')).filter((r) => /[A-Z]{26}/.test(sortedLetters(r.chars, 'A', 'Z')) && /[a-z]{26}/.test(sortedLetters(r.chars, 'a', 'z'))).slice(0, 10);
    const keep = this.tplSelect.value;
    this.tplSelect.innerHTML = '';
    this.tplSelect.appendChild(el('option', { value: '' }, 'Pick automatically (closest match)'));
    for (const c of this.candidates) this.tplSelect.appendChild(el('option', { value: String(c.id) }, `${c.fullName || c.family} · ${matchPercent(c.score)}%`));
    if (this.template && ![...this.tplSelect.options].some((o) => o.value === String(this.template.id))) this.tplSelect.appendChild(el('option', { value: String(this.template.id) }, this.template.fullName || this.template.family));
    this.tplSelect.value = keep && [...this.tplSelect.options].some((o) => o.value === keep) ? keep : '';
    if (show) toast(`Found ${this.candidates.length} similar fonts. Pick one from the list or leave it on automatic.`);
    return this.candidates;
  }

  async browseFonts() {
    const list = this.app.fontList || await this.app.loadFontList();
    const full = list.filter((r) => sortedLetters(r.chars, 'A', 'Z').length === 26 && sortedLetters(r.chars, 'a', 'z').length === 26);
    const search = el('input', { type: 'search', class: 'text', placeholder: 'Search fonts by name' });
    const box = el('div', { class: 'font-pick' });
    const render = () => {
      const s = search.value.toLowerCase();
      box.innerHTML = '';
      full.filter((r) => !s || (r.fullName || r.family || '').toLowerCase().includes(s)).slice(0, 200).forEach((r) => {
        box.appendChild(el('button', { class: 'font-row', onclick: () => { this.setTemplate(r); close(); toast(`Missing letters will come from ${r.fullName || r.family}.`); } },
          el('span', {}, r.fullName || r.family), el('span', { class: 'muted small' }, r.source === 'bundled' ? 'in Glyphwave' : 'installed')));
      });
    };
    search.addEventListener('input', render);
    render();
    const close = modal('Choose a font to borrow from', el('div', {}, search, box));
    setTimeout(() => search.focus(), 50);
  }

  async build() {
    const samples = this.ws.samples().filter((s) => [...s.ch].length === 1);
    if (!samples.length) { toast('Name at least one letter first.'); return; }
    let tpl = this.template;
    if (!tpl) {
      const c = this.candidates.length ? this.candidates : await this.findCandidates(false);
      tpl = c[0];
      if (!tpl) { toast('Could not find a font to borrow the missing letters from.'); return; }
    }
    const bytes = await window.gw.fonts.bytes(tpl.file);
    const template = parseFontBuffer(bytes, tpl.face || 0);
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, 30)); // let the button show it is busy
    const res = generateFont(samples, template, {
      familyName: this.family.value.trim() || 'My Glyphwave Font', styleName: this.style.value.trim() || 'Regular',
      matchWeight: this.matchWeight.checked, matchSlant: this.matchSlant.checked, borrowOwn: this.borrowOwn.checked,
    });
    res.ms = performance.now() - t0;
    res.templateName = tpl.fullName || tpl.family;
    this.result = res;
    this.renderResult();
  }

  renderResult() {
    const { report, info } = this.result;
    // re-read the saved bytes so the preview shows exactly what goes into the file
    const font = parseFontBuffer(new Uint8Array(this.result.font.toArrayBuffer()));
    const counts = { yours: 0, derived: 0, template: 0 };
    Object.values(report).forEach((s) => counts[s]++);
    const sampleIn = el('textarea', { class: 'text', rows: 2 }, 'The quick brown fox jumps over the lazy dog 1986');
    const prev = el('canvas', { class: 'fm-preview' });
    const draw = () => drawText(prev, font, sampleIn.value, 56);
    sampleIn.addEventListener('input', draw);
    const grid = el('div', { class: 'glyph-grid' });
    const order = (c) => /[A-Z]/.test(c) ? 0 : /[a-z]/.test(c) ? 1 : /[0-9]/.test(c) ? 2 : 3;
    for (const ch of Object.keys(report).sort((a, b) => order(a) - order(b) || a.charCodeAt(0) - b.charCodeAt(0))) {
      const c = el('canvas', { width: 56, height: 64, title: `${ch}: ${labelFor(report[ch])}` });
      drawGlyphCell(c, font, ch, SOURCE_COLOURS[report[ch]]);
      grid.appendChild(c);
    }
    const otfBtn = el('button', { class: 'btn primary' }, 'Save .otf');
    const ttfBtn = el('button', { class: 'btn primary' }, 'Save .ttf');
    const base = safeName(font.names?.fontFamily?.en || this.family.value) + '-' + safeName(this.style.value || 'Regular');
    otfBtn.addEventListener('click', busy(otfBtn, async () => {
      const p = await window.gw.save({ defaultName: base + '.otf', filters: [{ name: 'OpenType font', extensions: ['otf'] }], data: new Uint8Array(this.result.font.toArrayBuffer()) });
      if (p) toast('Saved ' + p);
    }));
    ttfBtn.addEventListener('click', busy(ttfBtn, async () => {
      const ttf = await window.gw.toTTF(new Uint8Array(this.result.fontTT.toArrayBuffer()));
      const p = await window.gw.save({ defaultName: base + '.ttf', filters: [{ name: 'TrueType font', extensions: ['ttf'] }], data: ttf });
      if (p) toast('Saved ' + p);
    }));
    this.out.innerHTML = '';
    this.out.append(
      el('h3', {}, 'Your font'),
      el('div', { class: 'legend' },
        el('span', { style: `--c:${SOURCE_COLOURS.yours}` }, `${counts.yours} traced from your picture`),
        el('span', { style: `--c:${SOURCE_COLOURS.derived}` }, `${counts.derived} made from your letters`),
        el('span', { style: `--c:${SOURCE_COLOURS.template}` }, `${counts.template} borrowed from ${this.result.templateName}`)),
      el('div', { class: 'small muted' }, describeInfo(info)),
      prev, sampleIn, grid,
      el('div', { class: 'row' }, otfBtn, ttfBtn),
      el('div', { class: 'small muted' }, 'Both files work on Windows, Mac and Linux. OTF keeps the curves exactly; TTF is the most widely supported.'));
    requestAnimationFrame(draw);
  }
}

function sortedLetters(chars, a, z) { return [...new Set([...(chars || '')].filter((c) => c >= a && c <= z))].sort().join(''); }
function labelFor(s) { return s === 'yours' ? 'traced from your picture' : s === 'derived' ? 'made from one of your letters' : 'borrowed and adjusted'; }
function safeName(s) { return String(s).replace(/[^A-Za-z0-9_-]+/g, '') || 'Font'; }

function describeInfo(info) {
  const bits = [];
  if (info.weightDelta) bits.push(`borrowed letters made ${info.weightDelta > 0 ? 'bolder' : 'lighter'}`);
  if (Math.abs(info.slantDeg) > 2) bits.push(`slanted ${info.slantDeg.toFixed(0)}°`);
  if (Math.abs(info.hAll - 1) > 0.05) bits.push(`${info.hAll > 1 ? 'widened' : 'narrowed'} ${Math.round(Math.abs(info.hAll - 1) * 100)}%`);
  return bits.length ? 'Adjustments: ' + bits.join(', ') + '.' : '';
}

export function drawText(canvas, font, text, size) {
  const lines = (text || ' ').split('\n');
  const dpr = window.devicePixelRatio || 1;
  const scale = size / font.unitsPerEm;
  let w = 10;
  for (const l of lines) w = Math.max(w, font.getAdvanceWidth(l, size) + 20);
  const lh = size * 1.25;
  const cssW = canvas.parentElement ? canvas.parentElement.clientWidth - 4 : 600;
  const fit = Math.min(1, cssW / w);
  canvas.width = Math.ceil(cssW * dpr); canvas.height = Math.ceil((lines.length * lh * fit + size * 0.4) * dpr);
  canvas.style.width = cssW + 'px'; canvas.style.height = canvas.height / dpr + 'px';
  const c = canvas.getContext('2d');
  c.setTransform(dpr * fit, 0, 0, dpr * fit, 0, 0);
  c.fillStyle = '#e8f6ff';
  lines.forEach((l, i) => {
    const p = font.getPath(l, 10, size * 0.95 + i * lh, size);
    p.fill = '#e8f6ff';
    p.draw(c);
  });
  void scale;
}

function drawGlyphCell(canvas, font, ch, colour) {
  const c = canvas.getContext('2d');
  const g = font.charToGlyph(ch);
  c.clearRect(0, 0, canvas.width, canvas.height);
  c.fillStyle = 'rgba(255,255,255,0.03)'; c.fillRect(0, 0, canvas.width, canvas.height);
  const size = 40;
  const adv = (g.advanceWidth / font.unitsPerEm) * size;
  const p = g.getPath((canvas.width - adv) / 2, 46, size);
  p.fill = colour;
  p.draw(c);
  c.fillStyle = 'rgba(255,255,255,0.35)'; c.font = '9px sans-serif'; c.fillText(ch, 3, 10);
}
