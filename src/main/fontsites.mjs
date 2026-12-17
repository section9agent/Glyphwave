// The free-font-site browser: a Glyphwave window for DaFont, FontSpace and other free font sites.
// You browse and download as you would in any browser. Fonts you download here are unpacked
// into Glyphwave's own folder and added to the font search straight away.
// Glyphwave never searches or downloads from these sites by itself.
import { BrowserWindow, WebContentsView, session, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { importFontFiles, safeName } from './fontimport.mjs';
export { importFontFiles };

export const SITES = [
  { id: 'dafont', name: 'DaFont', home: 'https://www.dafont.com/', search: (q) => `https://www.dafont.com/search.php?q=${q}` },
  { id: 'fontspace', name: 'FontSpace', home: 'https://www.fontspace.com/', search: (q) => `https://www.fontspace.com/search?q=${q}` },
  { id: 'google', name: 'Google Fonts', home: 'https://fonts.google.com/', search: (q) => `https://fonts.google.com/?query=${q}` },
  { id: '1001', name: '1001 Fonts', home: 'https://www.1001fonts.com/', search: null },
  { id: 'squirrel', name: 'Font Squirrel', home: 'https://www.fontsquirrel.com/', search: null },
];
// pages may only be opened on these sites (and their subdomains)
const DOMAINS = ['dafont.com', 'fontspace.com', 'fonts.google.com', '1001fonts.com', 'fontsquirrel.com'];
const BAR = 52;

const allowed = (url) => {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    return DOMAINS.some((d) => u.hostname === d || u.hostname.endsWith('.' + d));
  } catch { return false; }
};
export function setupFontSites({ downloadDir, onFontsAdded, rootUrl, preload }) {
  let win = null, bar = null, view = null;
  const ses = session.fromPartition('persist:fontsites');
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);

  const sendBar = (m) => { if (bar && !bar.webContents.isDestroyed()) bar.webContents.send('sites:state', m); };
  const state = (extra = {}) => {
    const wc = view && view.webContents;
    sendBar({ url: wc ? wc.getURL() : '', back: wc ? wc.navigationHistory.canGoBack() : false, forward: wc ? wc.navigationHistory.canGoForward() : false, loading: wc ? wc.isLoading() : false, ...extra });
  };

  ses.on('will-download', (_e, item) => {
    const name = item.getFilename();
    if (!/\.(zip|ttf|otf|ttc)$/i.test(name)) {
      item.cancel();
      state({ message: `${name} isn't a font or a zip of fonts, so Glyphwave didn't keep it.` });
      return;
    }
    const tmp = path.join(os.tmpdir(), 'glyphwave-dl-' + Date.now() + '-' + safeName(name));
    item.setSavePath(tmp);
    state({ message: `Downloading ${name}…` });
    item.once('done', (_ev, st) => {
      if (st !== 'completed') { state({ message: `The download of ${name} didn't finish.` }); return; }
      try {
        const data = fs.readFileSync(tmp);
        const fonts = importFontFiles(downloadDir, [{ name, data }], name.replace(/\.(zip|ttf|otf|ttc)$/i, ''));
        if (!fonts.length) state({ message: `${name} had no font files in it.` });
        else {
          state({ message: `Added ${fonts.length === 1 ? fonts[0] : fonts.length + ' fonts from ' + name} to Glyphwave's search.` });
          onFontsAdded({ name, fonts });
        }
      } catch (err) { state({ message: `Couldn't open ${name}: ${err.message}` }); }
      fs.rm(tmp, { force: true }, () => {});
    });
  });

  function layout() {
    const [w, h] = win.getContentSize();
    bar.setBounds({ x: 0, y: 0, width: w, height: BAR });
    view.setBounds({ x: 0, y: BAR, width: w, height: Math.max(0, h - BAR) });
  }

  function open(siteId, query = '') {
    const site = SITES.find((s) => s.id === siteId) || SITES[0];
    const q = encodeURIComponent(String(query || '').trim().slice(0, 100));
    const url = q && site.search ? site.search(q) : site.home;
    if (win && !win.isDestroyed()) {
      win.show(); win.focus();
      view.webContents.loadURL(url);
      sendBar({ query: query || '' });
      return true;
    }
    win = new BrowserWindow({ width: 1240, height: 860, minWidth: 700, minHeight: 500, title: 'Glyphwave · Free font sites', backgroundColor: '#0b0920', autoHideMenuBar: true });
    win.setMenuBarVisibility(false);
    bar = new WebContentsView({ webPreferences: { preload, contextIsolation: true, sandbox: true } });
    view = new WebContentsView({ webPreferences: { partition: 'persist:fontsites', contextIsolation: true, sandbox: true, nodeIntegration: false, javascript: true } });
    win.contentView.addChildView(bar);
    win.contentView.addChildView(view);
    layout();
    win.on('resize', layout);
    win.on('closed', () => { win = null; bar = null; view = null; });
    const wc = view.webContents;
    // only free font sites open here; anything else is blocked (ads, trackers, other sites)
    wc.on('will-navigate', (e, url) => { if (!allowed(url)) { e.preventDefault(); state({ message: 'Glyphwave only opens the free font sites in this window.' }); } });
    wc.setWindowOpenHandler(({ url }) => { if (allowed(url)) wc.loadURL(url); else state({ message: 'Glyphwave only opens the free font sites in this window.' }); return { action: 'deny' }; });
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading']) wc.on(ev, () => state());
    wc.on('did-fail-load', (_e, code, desc, url, main) => { if (main && code !== -3) state({ message: `That page didn't load (${desc}). Check your internet connection.` }); });
    bar.webContents.loadURL(rootUrl + 'src/renderer/fontsites.html');
    bar.webContents.once('did-finish-load', () => sendBar({ sites: SITES.map(({ id, name }) => ({ id, name })), query: query || '', site: site.id }));
    wc.loadURL(url);
    return true;
  }

  ipcMain.handle('sites:open', (_e, siteId, query) => open(siteId, query));
  ipcMain.on('sites:nav', (e, cmd, arg) => {
    if (!view || !bar || e.sender !== bar.webContents) return;
    const wc = view.webContents;
    if (cmd === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (cmd === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (cmd === 'reload') wc.reload();
    else if (cmd === 'site') {
      const site = SITES.find((s) => s.id === arg?.id); if (!site) return;
      const q = encodeURIComponent(String(arg.query || '').trim().slice(0, 100));
      wc.loadURL(q && site.search ? site.search(q) : site.home);
    } else if (cmd === 'folder') shell.openPath(downloadDir);
  });
  return { open };
}
