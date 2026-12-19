// Reading a zip or a folder of letter pictures (one letter per picture) for import.
import fs from 'node:fs';
import path from 'node:path';
import { readZip } from './zip.mjs';

const IMG = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif', avif: 'image/avif' };
const MAX_FILES = 400, MAX_EACH = 25 * 1024 * 1024, MAX_TOTAL = 300 * 1024 * 1024;

const extOf = (n) => (n.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
const skip = (rel) => /(^|\/)(__MACOSX|\.[^/]*)(\/|$)/.test(rel) || /(^|\/)\._/.test(rel) || /(^|\/)(thumbs\.db|desktop\.ini)$/i.test(rel);

// Returns { name, files: [{ name, rel, dataUrl }], skipped, tooMany }
export function readLetterImages(src) {
  const entries = [];
  let total = 0, skipped = 0, tooMany = false;
  const add = (rel, data) => {
    rel = rel.replace(/\\/g, '/');
    const ext = extOf(rel);
    if (skip(rel) || !IMG[ext]) return;
    if (entries.length >= MAX_FILES) { tooMany = true; return; }
    if (data.length > MAX_EACH || total + data.length > MAX_TOTAL) { skipped++; return; }
    total += data.length;
    entries.push({ rel, name: path.posix.basename(rel), dataUrl: `data:${IMG[ext]};base64,${data.toString('base64')}` });
  };
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    const walk = (dir, rel, depth) => {
      for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const r = rel ? rel + '/' + d.name : d.name;
        if (skip(r)) continue;
        if (d.isDirectory()) { if (depth < 3) walk(path.join(dir, d.name), r, depth + 1); }
        else if (d.isFile() && IMG[extOf(d.name)]) {
          const s = fs.statSync(path.join(dir, d.name));
          if (s.size > MAX_EACH) { skipped++; continue; }
          add(r, fs.readFileSync(path.join(dir, d.name)));
        }
      }
    };
    walk(src, '', 0);
  } else {
    if (st.size > MAX_TOTAL) throw new Error('That zip is too big to import (over 300 MB).');
    for (const e of readZip(fs.readFileSync(src))) add(e.name, Buffer.from(e.data));
  }
  return { name: path.basename(src).replace(/\.zip$/i, ''), files: entries, skipped, tooMany };
}
