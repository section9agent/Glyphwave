// Builds src/core/ocr-templates.json: shape templates of printable ASCII from common UI fonts,
// used to read the printed labels on character-map sheets. Run: node tools/make-ocr-templates.mjs [extra font files...]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFontBuffer } from '../src/core/fontIndex.mjs';
import { rasterGlyph } from '../src/core/pathRaster.mjs';
import { ocrSignature, OCR } from '../src/core/labelocr.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = (f) => path.join(ROOT, 'fonts', 'bundled', f);
const files = [
  'OpenSans[wdth,wght].ttf', 'NotoSans[wdth,wght].ttf', 'Lato-Regular.ttf', 'SourceSans3[wght].ttf', 'Inter[opsz,wght].ttf',
  'PT_Sans-Web-Regular.ttf', 'Montserrat[wght].ttf', 'Nunito[wght].ttf', 'Poppins-Regular.ttf', 'IBMPlexSans[wdth,wght].ttf',
  'Barlow-Regular.ttf', 'Rubik[wght].ttf', 'NotoSerif[wdth,wght].ttf', 'PT_Serif-Web-Regular.ttf', 'IBMPlexMono-Regular.ttf',
].map(B).concat(process.argv.slice(2));

const chars = [];
for (let c = 33; c < 127; c++) chars.push(String.fromCharCode(c));
const templates = [];
let maxAbs = 0;
const raw = [];
for (const f of files) {
  let font;
  try { font = parseFontBuffer(fs.readFileSync(f)); } catch (e) { console.warn('skip', f, e.message); continue; }
  const H = font.charToGlyph('H');
  const capUnits = H.getBoundingBox().y2 || font.unitsPerEm * 0.7;
  // big, and small the way tiny printed labels look (soft, a few pixels tall)
  for (const cap of [48, 11, 7.5]) {
    const ppu = cap / capUnits;
    for (const ch of chars) {
      const g = font.charToGlyph(ch);
      if (!g || g.index === 0) continue;
      const bb = g.getBoundingBox();
      const r = rasterGlyph(g, ppu, 2);
      if (!r) continue;
      const s = ocrSignature(r.data, r.width, r.height);
      if (!s) continue;
      for (const v of s.sig) maxAbs = Math.max(maxAbs, Math.abs(v));
      raw.push({ c: ch, sig: s.sig, a: +(s.bw / s.bh).toFixed(3), h: +((bb.y2 - bb.y1) / capUnits).toFixed(3), b: +(bb.y1 / capUnits).toFixed(3), f: path.basename(f).replace(/\..*$/, '') });
    }
  }
  console.log('ok', path.basename(f));
}
for (const t of raw) {
  const bytes = Buffer.alloc(OCR * OCR);
  for (let i = 0; i < t.sig.length; i++) bytes[i] = Math.round(128 + (t.sig[i] / maxAbs) * 127);
  templates.push({ c: t.c, s: bytes.toString('base64'), a: t.a, h: t.h, b: t.b, f: t.f });
}
fs.writeFileSync(path.join(ROOT, 'src', 'core', 'ocr-templates.json'), JSON.stringify({ size: OCR, scale: maxAbs, templates }));
console.log(templates.length, 'templates');
