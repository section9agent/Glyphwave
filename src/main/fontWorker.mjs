// Background worker: keeps the font index in memory, builds it, and runs matching.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { parseFontBuffer, buildEntry, ttcFaceCount } from '../core/fontIndex.mjs';
import { rankFonts, guessChars } from '../core/identify.mjs';

const { cacheFile, bundledDir, systemDirs, onlineDir, downloadDir, settingsFile } = workerData;
const CACHE_VERSION = 3;
let entries = [];
let ready = false;

function walk(dir, out, depth = 0) {
  if (depth > 6) return;
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of list) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, out, depth + 1);
    else if (/\.(ttf|otf|ttc)$/i.test(d.name)) out.push(p);
  }
}

function send(type, data) { parentPort.postMessage({ type, ...data }); }

function loadCache() {
  try {
    const c = v8.deserialize(fs.readFileSync(cacheFile));
    if (c.version === CACHE_VERSION) return c;
  } catch { /* no cache yet */ }
  return { version: CACHE_VERSION, files: {} };
}

function saveCache(files) {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, v8.serialize({ version: CACHE_VERSION, files }));
  } catch (e) { send('log', { message: 'could not save font cache: ' + e.message }); }
}

async function buildIndex(force = false) {
  ready = false;
  const cache = force ? { version: CACHE_VERSION, files: {} } : loadCache();
  const files = [];
  const b = []; walk(bundledDir, b); for (const f of b) files.push({ file: f, source: 'bundled' });
  const sysPlaces = [];
  for (const d of systemDirs) {
    const s = []; walk(d, s);
    let exists = false; try { exists = fs.statSync(d).isDirectory(); } catch { /* not there */ }
    sysPlaces.push({ dir: d, exists, files: s.length });
    for (const f of s) files.push({ file: f, source: 'installed' });
  }
  const dl = []; if (downloadDir) walk(downloadDir, dl); for (const f of dl) files.push({ file: f, source: 'downloaded' });
  let folders = [];
  try { folders = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).folders || []; } catch { /* none */ }
  const u = []; for (const d of folders) walk(d, u); for (const f of u) files.push({ file: f, source: 'folder' });
  const o = []; if (onlineDir) walk(onlineDir, o); for (const f of o) files.push({ file: f, source: 'online' });
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(onlineDir, 'meta.json'), 'utf8')); } catch { /* none */ }
  const seenFile = new Set();
  const next = {};
  let done = 0, added = 0;
  for (const { file, source } of files) {
    done++;
    if (seenFile.has(file)) continue; // a font folder can overlap the system folders
    seenFile.add(file);
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    const key = file;
    const c = cache.files[key];
    if (c && c.mtime === st.mtimeMs && c.size === st.size) { next[key] = c; for (const e of c.faces) e.source = source; }
    else {
      const faces = [];
      try {
        const buf = fs.readFileSync(file);
        const n = Math.min(ttcFaceCount(buf), 8);
        for (let k = 0; k < n; k++) {
          try {
            const font = parseFontBuffer(buf, k);
            const e = buildEntry(font, { file, face: k, source });
            if (e.charCount >= 10) faces.push(e);
          } catch { /* unreadable face */ }
        }
      } catch { /* unreadable file */ }
      next[key] = { mtime: st.mtimeMs, size: st.size, faces };
      added++;
    }
    if (done % 10 === 0) send('progress', { done, total: files.length });
    if (added && added % 40 === 0) await new Promise((r) => setImmediate(r));
  }
  entries = [];
  for (const v of Object.values(next)) for (const e of v.faces) entries.push(e);
  entries.forEach((e, i) => { e.id = i; e.online = e.source === 'online' ? meta[path.basename(e.file)] || null : null; });
  if (added || force || Object.keys(next).length !== Object.keys(cache.files).length) saveCache(next);
  ready = true;
  const places = { system: sysPlaces, downloads: { dir: downloadDir, files: dl.length, fonts: entries.filter((e) => e.source === 'downloaded').length }, installed: entries.filter((e) => e.source === 'installed').length };
  send('ready', { places, count: entries.length, bundled: entries.filter((e) => e.source === 'bundled').length, online: entries.filter((e) => e.source === 'online').length, folder: entries.filter((e) => e.source === 'folder').length });
}

function summary(e) {
  return {
    id: e.id, file: e.file, face: e.face, source: e.source, family: e.family, subfamily: e.subfamily,
    fullName: e.fullName, postScriptName: e.postScriptName, online: e.online || null, weight: e.weight, italicAngle: e.italicAngle, chars: Object.keys(e.chars).join(''),
  };
}

parentPort.on('message', async (msg) => {
  const { id, cmd } = msg;
  try {
    if (cmd === 'build') { await buildIndex(!!msg.force); parentPort.postMessage({ id, ok: true }); return; }
    if (!ready && cmd !== 'status') { parentPort.postMessage({ id, error: 'The font list is still being built. Try again in a moment.' }); return; }
    if (cmd === 'status') parentPort.postMessage({ id, result: { ready, count: entries.length } });
    else if (cmd === 'list') parentPort.postMessage({ id, result: entries.map(summary) });
    else if (cmd === 'rank') {
      const pool = msg.sources && msg.sources.length ? entries.filter((e) => msg.sources.includes(e.source)) : entries;
      const res = rankFonts(msg.query, pool, { limit: msg.limit || 30 });
      parentPort.postMessage({ id, result: res.map((r) => ({ ...summary(r.entry), score: r.score, shape: r.shape, prop: r.prop, matched: r.matched, missing: r.missing })) });
    } else if (cmd === 'guess') {
      const pool = entries.filter((e) => e.source === 'bundled');
      parentPort.postMessage({ id, result: guessChars(msg.query, pool.length ? pool : entries, { top: 3 }) });
    } else if (cmd === 'signature') {
      const e = entries[msg.fontId];
      const out = {};
      for (const ch of msg.chars || []) if (e && e.chars[ch]) out[ch] = e.chars[ch].sig;
      parentPort.postMessage({ id, result: out });
    } else parentPort.postMessage({ id, error: 'unknown command ' + cmd });
  } catch (e) {
    parentPort.postMessage({ id, error: e.message || String(e) });
  }
});
