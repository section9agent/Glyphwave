// Screen 1: "What font is this?"
import { LetterWorkspace } from './workspace.mjs';
import { el, toast, busy, useFontFile, grayToCanvas } from './ui.mjs';
import { sigToGray } from '../core/signature.mjs';

export function matchPercent(score) { return Math.max(1, Math.min(99, Math.round(100 * Math.exp(-2.2 * score)))); }

export class IdentifyView {
  constructor(root, app) {
    this.app = app;
    this.results = [];
    const main = el('div', { class: 'view-main' });
    const side = el('aside', { class: 'side' });
    root.append(main, side);
    this.ws = new LetterWorkspace(main, { mode: 'ink', textLabel: 'Text in the picture (optional, but it helps a lot)' });
    this.ws.onChange = () => { this.findBtn.disabled = !this.ws.glyphs.length; };
    side.appendChild(this.ws.settings);
    this.useInstalled = el('input', { type: 'checkbox', checked: true });
    this.useOnline = el('input', { type: 'checkbox', checked: true });
    this.useFolders = el('input', { type: 'checkbox', checked: true });
    this.findBtn = el('button', { class: 'btn primary wide big', disabled: true }, 'Find the font');
    this.findBtn.addEventListener('click', busy(this.findBtn, () => this.find()));
    this.resultsBox = el('div', { class: 'results' });
    this.onlineInfo = el('div', { class: 'small muted' }, 'Checking…');
    this.onlineBar = el('div', { class: 'meter wide', style: 'display:none' }, el('span', { style: 'width:0%' }));
    this.onlineBtn = el('button', { class: 'btn small primary', onclick: () => this.onlineToggle() }, 'Download');
    this.onlineRemoveBtn = el('button', { class: 'btn small ghost', onclick: () => this.onlineRemove() }, 'Remove');
    this.folderList = el('div', { class: 'folder-list' });
    this.lookupInput = el('input', { type: 'text', class: 'text', placeholder: 'Font name, or words like "disney script"' });
    const site = (label, id, title) => el('button', { class: 'btn small ghost', title, onclick: () => this.lookup(id) }, label);
    side.append(el('div', { class: 'panel-block' },
      el('h3', {}, '3 · Search'),
      el('label', { class: 'check' }, this.useInstalled, 'Fonts installed on this computer'),
      el('label', { class: 'check' }, this.useFolders, 'Your font folders and downloaded fonts'),
      el('label', { class: 'check' }, this.useOnline, 'Online library (when downloaded)'),
      this.findBtn,
      el('div', { class: 'small muted' }, 'Named letters count most. Unnamed ones are still used, but give weaker clues.')),
    el('div', { class: 'panel-block grow' }, el('h3', {}, 'Closest fonts'), this.resultsBox),
    el('div', { class: 'panel-block' },
      el('h3', {}, 'Online library'),
      el('div', { class: 'small' }, 'About 1,900 free fonts from Google Fonts and other open-source collections, listed by Fontsource. Glyphwave downloads them once (about 80 MB) and then compares your letters with them, even offline. All are free for personal and commercial use; each result shows its licence.'),
      this.onlineInfo, this.onlineBar,
      el('div', { class: 'row' }, this.onlineBtn, this.onlineRemoveBtn)),
    el('div', { class: 'panel-block' },
      el('h3', {}, 'Free font sites'),
      el('div', { class: 'small muted' }, "These sites don't let apps search them, so Glyphwave opens them in its own window. Search and download there as usual: any font you download is added to Glyphwave's search right away, and the search runs again. Check the licence on each font page, since many DaFont fonts are free for personal use only."),
      this.lookupInput,
      el('div', { class: 'row wrap' },
        site('DaFont', 'dafont', 'Open DaFont'),
        site('FontSpace', 'fontspace', 'Open FontSpace'),
        site('Google Fonts', 'google', 'Open Google Fonts'),
        site('1001 Fonts', '1001', 'Open 1001 Fonts'),
        site('Font Squirrel', 'squirrel', 'Open Font Squirrel'))),
    el('div', { class: 'panel-block' },
      el('h3', {}, 'Where Glyphwave looks for fonts'),
      el('div', { class: 'small muted' }, 'Found on this computer automatically:'),
      this.placesList = el('div', { class: 'folder-list' }, el('div', { class: 'small muted' }, 'Looking…')),
      this.downloadsInfo = el('div', { class: 'small' }),
      el('div', { class: 'row wrap' },
        el('button', { class: 'btn small', onclick: () => this.addFiles(), title: 'Font files (.ttf, .otf) or the zips they came in' }, 'Add font files'),
        el('button', { class: 'btn small ghost', onclick: () => window.gw.fonts.openDownloads() }, 'Open that folder')),
      el('div', { class: 'small muted' }, 'Your own folders (searched without installing anything):'),
      this.folderList,
      el('div', { class: 'row' }, el('button', { class: 'btn small', onclick: () => this.addFolder() }, 'Add a folder'))));
    window.gw.online.onEvent((m) => this.onlineShow(m));
    window.gw.online.status().then((m) => this.onlineShow(m));
    this.refreshFolders();
    this.refreshPlaces();
    window.gw.fonts.onEvent((m) => { if (m.type === 'ready') this.refreshPlaces(); });
    window.gw.fonts.onAdded((m) => this.fontsAdded(m));
    this.resultsBox.appendChild(el('div', { class: 'muted small' }, 'Results show up here.'));
  }

  async find() {
    if (!this.app.fontsReady) { toast('The font list is still being built. It only takes a moment.'); return; }
    const q = this.ws.queries().map(({ sig, w, h, stroke, ch, crop }) => ({ sig, w, h, stroke, ch: ch || null, crop }));
    if (!q.length) return;
    const sources = ['bundled', this.useInstalled.checked && 'installed', this.useFolders.checked && 'folder', this.useFolders.checked && 'downloaded', this.useOnline.checked && 'online'].filter(Boolean);
    const t0 = performance.now();
    this.results = await window.gw.fonts.rank(q, { sources, limit: 25 });
    this.lastMs = performance.now() - t0;
    this.renderResults();
  }

  renderResults() {
    const box = this.resultsBox;
    box.innerHTML = '';
    const named = this.ws.glyphs.filter((g) => g.ch).length;
    if (!named) box.appendChild(el('div', { class: 'note' }, 'Tip: none of the letters are named yet, so these are rougher guesses. Type the text and search again.'));
    const sample = (this.ws.textInput.value.trim() || 'Hamburgefonstiv').slice(0, 40);
    this.results.forEach((r, i) => {
      const pct = matchPercent(r.score);
      const prev = el('div', { class: 'res-preview' }, sample);
      const card = el('div', { class: 'result' + (i === 0 ? ' top' : '') },
        el('div', { class: 'res-head' },
          el('div', { class: 'res-rank' }, String(i + 1)),
          el('div', { class: 'res-name' }, el('div', { class: 'fam' }, r.family || r.fullName), el('div', { class: 'sub' }, `${r.subfamily || ''} · ${sourceText(r)}`)),
          el('div', { class: 'res-pct' }, el('div', { class: 'meter' }, el('span', { style: `width:${pct}%` })), pct + '%')),
        prev,
        el('div', { class: 'res-actions' },
          el('button', { class: 'btn small ghost', onclick: () => this.compare(r, card) }, 'Compare letters'),
          el('button', { class: 'btn small ghost', onclick: () => window.gw.fonts.showInFolder(r.file) }, 'Show file'),
          r.source === 'bundled' || r.source === 'online' ? el('button', { class: 'btn small ghost', onclick: () => window.gw.fonts.saveCopy(r.file) }, 'Save a copy') : null,
          r.online ? el('button', { class: 'btn small ghost', onclick: () => window.gw.openWeb(fontPage(r.online)) }, 'Font page') : null,
          el('button', { class: 'btn small', onclick: () => this.app.useAsTemplate(r) }, 'Use in Font Maker')));
      box.appendChild(card);
      useFontFile(r.file).then((fam) => { if (fam) prev.style.fontFamily = `'${fam}'`; else prev.classList.add('nopreview'); });
    });
    // only suggest the top name for a site search when it is a reasonably close match
    if (this.results[0] && matchPercent(this.results[0].score) >= 50 && !this.lookupInput.value.trim()) this.lookupInput.value = this.results[0].family || '';
    box.appendChild(el('div', { class: 'muted small' }, `Compared against ${this.app.fontCount} fonts in ${(this.lastMs / 1000).toFixed(1)} s. The percentage is a rough likeness score, not a certainty.`));
  }

  lookup(siteId) {
    window.gw.openFontSite(siteId, this.lookupInput.value.trim());
  }

  async refreshPlaces() {
    const pl = await window.gw.fonts.places();
    if (!pl) return;
    this.placesList.innerHTML = '';
    for (const d of pl.system.filter((x) => x.exists)) {
      this.placesList.appendChild(el('div', { class: 'folder-item' }, el('span', { class: 'mono small', title: d.dir }, d.dir), el('span', { class: 'small muted' }, `${d.files} font file${d.files === 1 ? '' : 's'}`)));
    }
    if (!pl.system.some((x) => x.exists)) this.placesList.appendChild(el('div', { class: 'small muted' }, 'No system font folders were found.'));
    this.downloadsInfo.textContent = pl.downloads.files
      ? `Fonts you downloaded through Glyphwave: ${pl.downloads.files} file${pl.downloads.files === 1 ? '' : 's'}.`
      : 'Fonts you download through Glyphwave are kept in its own folder. None yet.';
  }

  async addFiles() {
    const r = await window.gw.fonts.addFiles();
    if (!r) return;
    if (r.errors.length) toast("Couldn't open " + r.errors.join('; '));
    else if (!r.fonts.length) toast('No font files were found in what you picked.');
  }

  async fontsAdded(m) {
    toast(`Added ${m.fonts.length === 1 ? m.fonts[0] : m.fonts.length + ' fonts'} from ${m.name}.` + (this.results ? ' Running the search again.' : ''));
    this.refreshPlaces();
    if (this.results && this.ws.glyphs.length) await this.find();
  }

  onlineShow(m) {
    if (!m) return;
    this.online = m;
    const pct = m.total ? Math.round((m.done / m.total) * 100) : 0;
    this.onlineBar.style.display = m.running ? '' : 'none';
    this.onlineBar.firstChild.style.width = pct + '%';
    this.onlineBtn.textContent = m.running ? 'Stop' : m.downloaded ? 'Check for new fonts' : 'Download';
    this.onlineRemoveBtn.style.display = m.downloaded && !m.running ? '' : 'none';
    let t;
    if (m.running) t = `Downloading ${m.done} of ${m.total} fonts${m.failed ? ` (${m.failed} could not be fetched)` : ''}…`;
    else if (m.indexing) t = 'Reading the new fonts…';
    else if (m.error) t = m.error;
    else if (m.downloaded) t = `${m.downloaded} fonts downloaded${m.failed ? `, ${m.failed} could not be fetched` : ''}. They are searched like the others.`;
    else t = 'Not downloaded yet. Needs an internet connection once.';
    this.onlineInfo.textContent = t;
    if (m.finished && !m.error) toast(`Online library ready: ${m.downloaded} fonts.`);
  }

  async onlineToggle() {
    if (this.online?.running) { await window.gw.online.stop(); return; }
    this.onlineShow(await window.gw.online.start(null));
  }

  async onlineRemove() {
    if (!confirm('Remove the downloaded online fonts from this computer? You can download them again later.')) return;
    this.onlineShow(await window.gw.online.remove());
  }

  async refreshFolders(list) {
    const folders = list || await window.gw.fonts.folders();
    this.folderList.innerHTML = '';
    if (!folders.length) this.folderList.appendChild(el('div', { class: 'small muted' }, 'No folders added.'));
    for (const d of folders) {
      this.folderList.appendChild(el('div', { class: 'folder-item' }, el('span', { class: 'mono small', title: d }, d),
        el('button', { class: 'btn icon ghost small', title: 'Stop searching this folder', onclick: async () => this.refreshFolders(await window.gw.fonts.removeFolder(d)) }, '×')));
    }
  }

  async addFolder() {
    const r = await window.gw.fonts.addFolder();
    if (r) { this.refreshFolders(r); toast('Folder added. Glyphwave is reading its fonts.'); }
  }

  async compare(r, card) {
    const old = card.querySelector('.compare');
    if (old) { old.remove(); return; }
    const named = this.ws.glyphs.map((g, i) => ({ g, i })).filter(({ g }) => g.ch && [...g.ch].length === 1).slice(0, 16);
    if (!named.length) { toast('Name some letters first to compare them.'); return; }
    const sigs = await window.gw.fonts.signature(r.id, named.map(({ g }) => g.ch));
    const row = el('div', { class: 'compare' });
    for (const { g } of named) {
      const mine = grayToCanvas(sigToGray(this.ws.query(g).sig), [120, 230, 255]);
      const theirs = sigs[g.ch] ? grayToCanvas(sigToGray(sigs[g.ch]), [255, 120, 220]) : el('div', { class: 'missing' }, '—');
      row.appendChild(el('div', { class: 'pair', title: `${g.ch}: yours (blue) and the font's (pink)` }, mine, theirs, el('span', {}, g.ch)));
    }
    card.appendChild(row);
  }
}

function sourceText(r) {
  if (r.source === 'bundled') return 'free font in Glyphwave';
  if (r.source === 'installed') return 'installed on this computer';
  if (r.source === 'folder') return 'in your font folder';
  if (r.source === 'downloaded') return 'downloaded through Glyphwave';
  if (r.source === 'online') {
    const o = r.online || {};
    const where = o.type === 'google' ? 'Google Fonts' : 'open-source font';
    return `${where}${o.license ? ' · ' + o.license : ''}`;
  }
  return '';
}

function fontPage(o) {
  if (o.type === 'google') return `https://fonts.google.com/specimen/${encodeURIComponent(o.family).replace(/%20/g, '+')}`;
  return `https://fontsource.org/fonts/${o.id}`;
}
