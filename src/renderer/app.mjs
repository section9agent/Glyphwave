// Glyphwave window: header, tabs, font library status, About.
import { el, toast, modal } from './ui.mjs';
import { IdentifyView } from './identify.mjs';
import { FontMakerView } from './fontmaker.mjs';
import { LetteringView } from './lettering.mjs';

class App {
  constructor() {
    this.fontsReady = false;
    this.fontCount = 0;
    this.fontList = null;
    const tabs = [
      ['identify', 'Identify', 'What font is this?'],
      ['maker', 'Font Maker', 'Turn letters into a font file'],
      ['lettering', 'Lettering', 'Write with your own drawn letters'],
    ];
    this.status = el('button', { class: 'lib-status', title: 'Font library', onclick: () => this.libraryInfo() }, el('span', { class: 'dot' }), el('span', { class: 'txt' }, 'Loading fonts…'));
    const header = el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('div', { class: 'logo' }, 'GLYPHWAVE'), el('div', { class: 'sun' })),
      el('nav', { class: 'tabs' }, ...tabs.map(([id, name, sub]) => el('button', { class: 'tab', 'data-tab': id, onclick: () => this.show(id) }, el('span', { class: 'tab-name' }, name), el('span', { class: 'tab-sub' }, sub)))),
      el('div', { class: 'top-right' }, this.status, el('button', { class: 'btn ghost', onclick: () => this.about() }, 'About')));
    this.views = {};
    const body = el('main', { class: 'views' });
    for (const [id] of tabs) { const v = el('section', { class: 'view', id: 'view-' + id }); body.appendChild(v); this.views[id] = { node: v }; }
    document.body.append(header, body, el('div', { class: 'grid-floor' }));
    this.identify = new IdentifyView(this.views.identify.node, this);
    this.maker = new FontMakerView(this.views.maker.node, this);
    this.lettering = new LetteringView(this.views.lettering.node, this);
    this.show('identify');
    window.gw.fonts.onEvent((m) => this.onFontEvent(m));
    window.gw.fonts.status().then((s) => { if (s.ready) this.onFontEvent({ type: 'ready', count: s.count }); });
  }

  show(id) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === id));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + id));
    this.current = id;
    window.dispatchEvent(new Event('resize'));
  }

  onFontEvent(m) {
    const txt = this.status.querySelector('.txt');
    if (m.type === 'progress') { this.status.className = 'lib-status busy'; txt.textContent = `Reading fonts ${m.done}/${m.total}`; }
    else if (m.type === 'ready') {
      this.fontsReady = true; this.fontCount = m.count; this.fontList = null;
      this.status.className = 'lib-status ok';
      txt.textContent = `${m.count} fonts ready`;
    } else if (m.type === 'error') { this.status.className = 'lib-status bad'; txt.textContent = 'Font list problem'; toast(m.message); }
  }

  async loadFontList() { this.fontList = await window.gw.fonts.list(); return this.fontList; }

  useAsTemplate(rec) {
    this.maker.setTemplate(rec);
    this.show('maker');
    toast(`Font Maker will borrow missing letters from ${rec.fullName || rec.family}.`);
  }

  libraryInfo() {
    const rebuild = async () => { this.fontsReady = false; this.status.className = 'lib-status busy'; await window.gw.fonts.rebuild(); };
    modal('Font library', el('div', {},
      el('p', {}, `Glyphwave compares your letters with ${this.fontCount || 'its'} fonts: the free fonts that come with it, the fonts installed on this computer, your font folders, fonts you downloaded through Glyphwave, and the online library if you downloaded it. The system font folders are found by themselves, with nothing to set up.`),
      el('p', { class: 'muted' }, 'Installed fonts are read once and remembered. If you install new fonts, rescan so Glyphwave knows about them.')),
    [{ label: 'Rescan fonts', primary: true, onclick: rebuild }, { label: 'Close' }]);
  }

  async about() {
    const info = await window.gw.info();
    const list = el('div', { class: 'credits' }, ...info.licenses.map((l) => el('div', {}, el('b', {}, l.family), ' · ', l.license)));
    modal('About Glyphwave', el('div', { class: 'about' },
      el('div', { class: 'logo big' }, 'GLYPHWAVE'),
      el('p', {}, `Version ${info.version}`),
      el('p', { class: 'coded' }, 'Coded by Claude & Emmanuel Hoachlander'),
      el('p', { class: 'muted' }, 'Everything runs on your computer and nothing is uploaded. The internet is only used if you choose to download the online font library or open a font site.'),
      el('h3', {}, 'Built with'),
      el('p', { class: 'small' }, 'Electron · opentype.js (MIT) · fonteditor-core (MIT)'),
      el('h3', {}, `Included fonts (${info.licenses.length})`),
      el('p', { class: 'small muted' }, 'These fonts are free to use and share under the SIL Open Font License or Apache License 2.0. Their licence files are in the app folder under fonts/licenses.'),
      list));
  }
}

window.addEventListener('DOMContentLoaded', () => { window.glyphwave = new App(); });
