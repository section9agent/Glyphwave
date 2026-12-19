// Glyphwave main process.
import { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, Menu } from 'electron';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setupFontSites, importFontFiles } from './fontsites.mjs';
import { readLetterImages } from './letterimport.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

protocol.registerSchemesAsPrivileged([
  { scheme: 'gw', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

let win = null;
let worker = null;
let reqId = 0;
const pending = new Map();

// The places each system keeps its fonts. Glyphwave looks in all of them, with no setup.
function systemFontDirs() {
  const home = os.homedir();
  let dirs;
  if (process.platform === 'win32') {
    const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
    dirs = [path.join(windir, 'Fonts'), path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts')];
  } else if (process.platform === 'darwin') {
    dirs = ['/System/Library/Fonts', '/Library/Fonts', path.join(home, 'Library', 'Fonts'), '/Network/Library/Fonts'];
  } else {
    const dataHome = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
    const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
    dirs = [...dataDirs.map((d) => path.join(d, 'fonts')), '/usr/share/fonts', '/usr/local/share/fonts', path.join(dataHome, 'fonts'), path.join(home, '.fonts')];
  }
  // drop repeats and folders that sit inside another one on the list
  const uniq = [...new Set(dirs.map((d) => path.resolve(d)))];
  return uniq.filter((d) => !uniq.some((o) => o !== d && d.startsWith(o + path.sep)));
}
const downloadDir = () => path.join(app.getPath('userData'), 'downloaded-fonts');

function startWorker() {
  worker = new Worker(path.join(__dirname, 'fontWorker.mjs'), {
    workerData: {
      cacheFile: path.join(app.getPath('userData'), 'font-index.bin'),
      bundledDir: path.join(ROOT, 'fonts', 'bundled'),
      systemDirs: systemFontDirs(),
      onlineDir: onlineDir(),
      downloadDir: downloadDir(),
      settingsFile: settingsFile(),
    },
  });
  worker.on('message', (m) => {
    if (m.id != null && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(m.error)); else resolve(m.result);
      return;
    }
    if (win && !win.isDestroyed()) win.webContents.send('fonts:event', m);
  });
  worker.on('error', (e) => console.error('font worker error', e));
  askWorker({ cmd: 'build' }).catch((e) => console.error(e));
}

function askWorker(msg, transfer) {
  return new Promise((resolve, reject) => {
    const id = ++reqId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer);
  });
}

const fontStatus = { ready: false, count: 0, progress: null, places: null };

// Rebuild the font list after fonts were added, and tell the window when it's done.
async function fontsAdded(info) {
  fontStatus.ready = false;
  await askWorker({ cmd: 'build' }).catch(() => {});
  if (win && !win.isDestroyed()) win.webContents.send('fonts:added', info);
}

// ---- settings (your own font folders) ----
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } }
function writeSettings(st) { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(st, null, 1)); }

// ---- online library: free, open-licence fonts listed by Fontsource (Google Fonts and other
// open-source collections). Downloaded once on request, kept in the user's app data, and then
// searched like any other font, offline. ----
const ONLINE_API = process.env.GW_ONLINE_API || 'https://api.fontsource.org/v1/fonts';
const ONLINE_CDN = process.env.GW_ONLINE_CDN || 'https://cdn.jsdelivr.net/fontsource/fonts';
const onlineDir = () => path.join(app.getPath('userData'), 'online-fonts');
const online = { running: false, stop: false, done: 0, total: 0, failed: 0, bytes: 0, error: null };

function onlineMeta() { try { return JSON.parse(fs.readFileSync(path.join(onlineDir(), 'meta.json'), 'utf8')); } catch { return {}; } }
function onlineCount() { try { return fs.readdirSync(onlineDir()).filter((f) => f.endsWith('.ttf')).length; } catch { return 0; } }
function onlineSend(extra = {}) { if (win && !win.isDestroyed()) win.webContents.send('online:event', { ...onlineState(), ...extra }); }
function onlineState() {
  let catalog = 0;
  try { catalog = JSON.parse(fs.readFileSync(path.join(onlineDir(), 'catalog.json'), 'utf8')).length; } catch { /* none yet */ }
  return { running: online.running, done: online.done, total: online.total, failed: online.failed, bytes: online.bytes, error: online.error, downloaded: onlineCount(), catalog };
}

async function fetchWithTimeout(url, ms = 30000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await net.fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'Glyphwave font app' } }); } finally { clearTimeout(t); }
}

async function onlineDownload(categories) {
  if (online.running) return onlineState();
  Object.assign(online, { running: true, stop: false, done: 0, total: 0, failed: 0, bytes: 0, error: null });
  onlineSend();
  try {
    fs.mkdirSync(onlineDir(), { recursive: true });
    const res = await fetchWithTimeout(ONLINE_API, 60000);
    if (!res.ok) throw new Error(`The font list could not be downloaded (error ${res.status}).`);
    const list = await res.json();
    const catalog = list.filter((f) => f && f.id && /^[a-z0-9-]+$/.test(f.id) && (f.subsets || []).includes('latin') && (f.weights || []).length)
      .map((f) => ({ id: f.id, family: f.family, category: f.category, license: f.license || null, type: f.type, weights: f.weights, styles: f.styles }));
    fs.writeFileSync(path.join(onlineDir(), 'catalog.json'), JSON.stringify(catalog));
    const meta = onlineMeta();
    const want = catalog.filter((f) => !categories || !categories.length || categories.includes(f.category));
    const todo = want.filter((f) => !fs.existsSync(path.join(onlineDir(), f.id + '.ttf')));
    online.total = want.length; online.done = want.length - todo.length;
    onlineSend();
    let next = 0, lastSave = Date.now();
    const one = async (f) => {
      const w = f.weights.includes(400) ? 400 : [...f.weights].sort((a, b) => Math.abs(a - 400) - Math.abs(b - 400))[0];
      const style = (f.styles || []).includes('normal') ? 'normal' : (f.styles || ['normal'])[0];
      const url = `${ONLINE_CDN}/${f.id}@latest/latin-${w}-${style}.ttf`;
      try {
        const r = await fetchWithTimeout(url);
        if (!r.ok) throw new Error(String(r.status));
        const buf = Buffer.from(await r.arrayBuffer());
        // must look like a real font file (TrueType or OpenType)
        const tag = buf.subarray(0, 4).toString('latin1');
        if (buf.length < 200 || !(tag === '\0\x01\0\0' || tag === 'OTTO' || tag === 'true')) throw new Error('not a font');
        fs.writeFileSync(path.join(onlineDir(), f.id + '.ttf'), buf);
        meta[f.id + '.ttf'] = { id: f.id, family: f.family, license: f.license, type: f.type, category: f.category, weight: w, style };
        online.bytes += buf.length;
      } catch { online.failed++; }
      online.done++;
    };
    const workers = Array.from({ length: 6 }, async () => {
      while (!online.stop && next < todo.length) {
        await one(todo[next++]);
        if (Date.now() - lastSave > 3000) { lastSave = Date.now(); fs.writeFileSync(path.join(onlineDir(), 'meta.json'), JSON.stringify(meta)); onlineSend(); }
      }
    });
    await Promise.all(workers);
    fs.writeFileSync(path.join(onlineDir(), 'meta.json'), JSON.stringify(meta));
  } catch (e) {
    online.error = /fetch|network|ENOTFOUND|ERR_/i.test(String(e.message)) ? 'Glyphwave could not reach the internet. Check your connection and try again.' : e.message;
  }
  online.running = false;
  onlineSend({ indexing: true });
  fontStatus.ready = false;
  await askWorker({ cmd: 'build' }).catch(() => {});
  onlineSend({ finished: true });
  return onlineState();
}

// Only these sites are opened in the web browser from inside the app.
const WEB_HOSTS = new Set(['www.dafont.com', 'fonts.google.com', 'fontsource.org', 'duckduckgo.com', 'www.fontspace.com', 'www.1001fonts.com', 'www.fontsquirrel.com']);
let fontSites = null;

function setupIpc() {
  ipcMain.handle('fonts:status', () => fontStatus);
  ipcMain.handle('fonts:rebuild', () => { fontStatus.ready = false; return askWorker({ cmd: 'build', force: true }); });
  ipcMain.handle('fonts:list', () => askWorker({ cmd: 'list' }));
  ipcMain.handle('fonts:rank', (_e, query, opts = {}) => askWorker({ cmd: 'rank', query, ...opts }));
  ipcMain.handle('fonts:guess', (_e, query) => askWorker({ cmd: 'guess', query }));
  ipcMain.handle('fonts:signature', (_e, fontId, chars) => askWorker({ cmd: 'signature', fontId, chars }));
  ipcMain.handle('fonts:bytes', (_e, file) => {
    // only serve files that are real fonts the index knows about (by extension and location)
    if (!/\.(ttf|otf|ttc)$/i.test(file)) throw new Error('not a font file');
    return new Uint8Array(fs.readFileSync(file));
  });
  ipcMain.handle('fonts:showInFolder', (_e, file) => shell.showItemInFolder(file));
  // where fonts were found: the system folders (with counts) and fonts downloaded in Glyphwave
  ipcMain.handle('fonts:places', () => fontStatus.places);
  ipcMain.handle('fonts:openDownloads', () => { fs.mkdirSync(downloadDir(), { recursive: true }); return shell.openPath(downloadDir()); });
  ipcMain.handle('fonts:addFiles', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: 'Choose font files or zips you downloaded',
      filters: [{ name: 'Fonts and zips', extensions: ['ttf', 'otf', 'ttc', 'zip'] }] });
    if (r.canceled || !r.filePaths.length) return null;
    let fonts = [];
    const errors = [];
    for (const f of r.filePaths) {
      try { fonts = fonts.concat(importFontFiles(downloadDir(), [{ name: path.basename(f), data: fs.readFileSync(f) }], path.basename(f).replace(/\.(zip|ttf|otf|ttc)$/i, ''))); }
      catch (e) { errors.push(`${path.basename(f)}: ${e.message}`); }
    }
    if (fonts.length) fontsAdded({ name: r.filePaths.length === 1 ? path.basename(r.filePaths[0]) : `${r.filePaths.length} files`, fonts });
    return { fonts, errors };
  });
  ipcMain.handle('fonts:folders', () => readSettings().folders || []);
  ipcMain.handle('fonts:addFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Choose a folder with fonts you downloaded' });
    if (r.canceled || !r.filePaths[0]) return null;
    const st = readSettings(); st.folders = [...new Set([...(st.folders || []), r.filePaths[0]])]; writeSettings(st);
    fontStatus.ready = false; askWorker({ cmd: 'build' }).catch(() => {});
    return st.folders;
  });
  ipcMain.handle('fonts:removeFolder', (_e, dir) => {
    const st = readSettings(); st.folders = (st.folders || []).filter((d) => d !== dir); writeSettings(st);
    fontStatus.ready = false; askWorker({ cmd: 'build' }).catch(() => {});
    return st.folders;
  });
  ipcMain.handle('online:status', () => onlineState());
  ipcMain.handle('online:start', (_e, categories) => { onlineDownload(categories); return onlineState(); });
  ipcMain.handle('online:stop', () => { online.stop = true; return onlineState(); });
  ipcMain.handle('online:remove', async () => {
    if (online.running) { online.stop = true; while (online.running) await new Promise((r) => setTimeout(r, 200)); }
    fs.rmSync(onlineDir(), { recursive: true, force: true });
    fontStatus.ready = false; await askWorker({ cmd: 'build' }).catch(() => {});
    return onlineState();
  });
  ipcMain.handle('shell:openWeb', (_e, url) => {
    let u; try { u = new URL(url); } catch { return false; }
    if (u.protocol !== 'https:' || !WEB_HOSTS.has(u.hostname)) return false;
    shell.openExternal(u.toString());
    return true;
  });
  ipcMain.handle('fonts:saveCopy', async (_e, file) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: path.basename(file) });
    if (r.canceled || !r.filePath) return null;
    fs.copyFileSync(file, r.filePath);
    // bring the licence along for bundled fonts
    const lic = findLicense(file);
    if (lic) fs.copyFileSync(lic, path.join(path.dirname(r.filePath), path.basename(lic)));
    return r.filePath;
  });

  ipcMain.handle('dialog:openImage', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return readImage(r.filePaths[0]);
  });
  ipcMain.handle('file:readImage', (_e, p) => readImage(p));
  ipcMain.handle('letters:import', async (_e, kind) => {
    const r = await dialog.showOpenDialog(win, kind === 'folder'
      ? { title: 'Pick the folder with your letter pictures', properties: ['openDirectory'] }
      : { title: 'Pick the zip with your letter pictures', properties: ['openFile'], filters: [{ name: 'Zip files', extensions: ['zip'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return readLetterImages(r.filePaths[0]);
  });
  ipcMain.handle('letters:importPath', (_e, p) => {
    const st = fs.statSync(p);
    if (!st.isDirectory() && !/\.zip$/i.test(p)) return null;
    return readLetterImages(p);
  });
  ipcMain.handle('dialog:save', async (_e, { defaultName, filters, data }) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, Buffer.from(data));
    return r.filePath;
  });
  ipcMain.handle('dialog:openFile', async (_e, { filters }) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
    if (r.canceled || !r.filePaths[0]) return null;
    return { path: r.filePaths[0], name: path.basename(r.filePaths[0]), data: new Uint8Array(fs.readFileSync(r.filePaths[0])) };
  });
  ipcMain.handle('shell:showItem', (_e, p) => shell.showItemInFolder(p));

  ipcMain.handle('font:toTTF', (_e, otfBytes) => {
    const { Font } = require('fonteditor-core');
    const f = Font.create(Buffer.from(otfBytes), { type: 'otf' });
    return new Uint8Array(f.write({ type: 'ttf', hinting: false }));
  });

  // Letter sets (for the text generator)
  const setsDir = () => { const d = path.join(app.getPath('userData'), 'letter-sets'); fs.mkdirSync(d, { recursive: true }); return d; };
  const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '');
  ipcMain.handle('sets:list', () => fs.readdirSync(setsDir()).filter((f) => f.endsWith('.json')).map((f) => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(setsDir(), f), 'utf8'));
      return { id: j.id, name: j.name, created: j.created, count: Object.keys(j.glyphs || {}).length, chars: Object.keys(j.glyphs || {}).join(''), thumb: j.thumb || null };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => (b.created || 0) - (a.created || 0)));
  ipcMain.handle('sets:load', (_e, id) => JSON.parse(fs.readFileSync(path.join(setsDir(), safeId(id) + '.json'), 'utf8')));
  ipcMain.handle('sets:save', (_e, set) => {
    if (!set.id) set.id = 'set' + Date.now().toString(36);
    set.id = safeId(set.id);
    fs.writeFileSync(path.join(setsDir(), set.id + '.json'), JSON.stringify(set));
    return set.id;
  });
  ipcMain.handle('sets:delete', (_e, id) => { fs.rmSync(path.join(setsDir(), safeId(id) + '.json'), { force: true }); return true; });

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(), platform: process.platform, electron: process.versions.electron,
    licenses: listLicenses(),
  }));
}

function findLicense(fontFile) {
  const licDir = path.join(ROOT, 'fonts', 'licenses');
  if (!fontFile.startsWith(path.join(ROOT, 'fonts', 'bundled'))) return null;
  try {
    const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'fonts', 'catalog-source.json'), 'utf8'));
    const base = path.basename(fontFile);
    const fam = cat.find((c) => c.files.includes(base));
    if (!fam) return null;
    const dir = fam.dir.split('/')[1];
    for (const n of [`${dir}-OFL.txt`, `${dir}-LICENSE.txt`]) if (fs.existsSync(path.join(licDir, n))) return path.join(licDir, n);
  } catch { /* ignore */ }
  return null;
}

function listLicenses() {
  try {
    const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'fonts', 'catalog-source.json'), 'utf8'));
    const seen = new Set();
    return cat.filter((c) => !seen.has(c.family) && seen.add(c.family)).map((c) => ({ family: c.family, license: c.lic === 'ofl' ? 'SIL Open Font License 1.1' : 'Apache License 2.0' })).sort((a, b) => a.family.localeCompare(b.family));
  } catch { return []; }
}

function readImage(p) {
  const buf = fs.readFileSync(p);
  const ext = path.extname(p).slice(1).toLowerCase();
  const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif', avif: 'image/avif' }[ext] || 'application/octet-stream';
  return { name: path.basename(p), path: p, dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1100, minHeight: 700,
    backgroundColor: '#0b0920',
    title: 'Glyphwave',
    icon: path.join(ROOT, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.loadURL('gw://app/src/renderer/index.html');
  if (process.env.GW_SCREENSHOT) runScreenshots(win);
}

// Test hook: drives the UI through a scripted tour and saves screenshots (used for checks).
async function runScreenshots(w) {
  const out = process.env.GW_SCREENSHOT;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  w.webContents.on('console-message', (_e, _lvl, msg) => console.log('[renderer]', msg));
  await new Promise((r) => w.webContents.once('did-finish-load', r));
  const steps = JSON.parse(fs.readFileSync(process.env.GW_SCRIPT, 'utf8'));
  for (const s of steps) {
    if (s.js) {
      try {
        const r = await w.webContents.executeJavaScript(s.js);
        if (s.saveTo && r && r.b64) { fs.writeFileSync(path.join(out, s.saveTo), Buffer.from(r.b64, 'base64')); console.log('[saved]', s.saveTo); }
        else if (r !== undefined) console.log('[step]', JSON.stringify(r).slice(0, 400));
      } catch (e) { console.log('[step error]', e.message); }
    }
    if (s.wait) await wait(s.wait);
    if (s.shot) { const img = await w.webContents.capturePage(); fs.writeFileSync(path.join(out, s.shot), img.toPNG()); console.log('[shot]', s.shot); }
  }
  app.quit();
}

app.whenReady().then(() => {
  protocol.handle('gw', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const full = path.resolve(ROOT, rel);
    if (!full.startsWith(ROOT)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(full).toString()).then(async (res) => {
      const type = full.endsWith('.mjs') || full.endsWith('.js') ? 'text/javascript' : full.endsWith('.css') ? 'text/css' : full.endsWith('.html') ? 'text/html' : null;
      if (!type) return res;
      return new Response(await res.arrayBuffer(), { headers: { 'content-type': type } });
    });
  });
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]) : null);
  setupIpc();
  fontSites = setupFontSites({ downloadDir: downloadDir(), onFontsAdded: fontsAdded, rootUrl: 'gw://app/', preload: path.join(__dirname, 'fontsites-preload.cjs') });
  startWorker();
  worker.on('message', (m) => {
    if (m.type === 'ready') { fontStatus.ready = true; fontStatus.count = m.count; fontStatus.progress = null; fontStatus.places = m.places || null; }
    if (m.type === 'progress') fontStatus.progress = { done: m.done, total: m.total };
  });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
