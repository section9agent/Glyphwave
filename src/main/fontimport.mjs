// Unpacking fonts you downloaded (zips or font files) into Glyphwave's own folder.
import fs from 'node:fs';
import path from 'node:path';
import { readZip } from './zip.mjs';

const FONT_EXT = /\.(ttf|otf|ttc)$/i;
const KEEP_EXT = /\.(ttf|otf|ttc|txt|md|pdf|htm|html)$/i; // fonts plus their licence and read-me files
export const safeName = (s) => String(s).replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'font';

// Unpack downloaded files into dir. files: [{ name, data }]. Returns the font file names kept.
export function importFontFiles(dir, files, groupName) {
  const sub = path.join(dir, safeName(groupName));
  const fonts = [];
  const write = (name, data) => {
    const base = safeName(path.basename(name.replace(/\\/g, '/')));
    if (!KEEP_EXT.test(base) || base.startsWith('._')) return;
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, base), data);
    if (FONT_EXT.test(base)) fonts.push(base);
  };
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      for (const e of readZip(f.data)) if (!/(^|\/)__MACOSX\//.test(e.name)) {
        if (/\.zip$/i.test(e.name)) { for (const inner of readZip(e.data)) if (!/(^|\/)__MACOSX\//.test(inner.name)) write(inner.name, inner.data); }
        else write(e.name, e.data);
      }
    } else write(f.name, f.data);
  }
  if (!fonts.length) { try { fs.rmSync(sub, { recursive: true, force: true }); } catch { /* nothing */ } }
  return fonts;
}

