import fs from 'node:fs'; import v8 from 'node:v8';
import { loadFont, renderText, toPhoto, writePNG } from './synth.mjs';
import { detectGlyphs, glyphQuery, labelsFromText, fitGlyphsToText } from '../src/core/detect.mjs';
import { rankFonts } from '../src/core/identify.mjs';
const entries = v8.deserialize(fs.readFileSync('/tmp/gw-index.bin'));
const TEXT = process.argv[2] || 'Hamburgefonstiv';
const SIZE = +(process.argv[3] || 64), BLUR = +(process.argv[4] || 0.8), NOISE = +(process.argv[5] || 8), LABEL = process.argv[6] !== 'nolabel';
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const picks = [];
const pool = entries.filter((e) => e.chars.a && e.chars.H);
while (picks.length < 40) { const e = pool[Math.floor(rnd() * pool.length)]; if (!picks.includes(e)) picks.push(e); }
let top1 = 0, top5 = 0, fam1 = 0, fam5 = 0, segOK = 0; const fails = [];
for (const [i, e] of picks.entries()) {
  const font = loadFont(e.file, e.face);
  const g = renderText(font, TEXT, SIZE);
  const photo = toPhoto(g, { blur: BLUR, noise: NOISE, seed: i + 1 });
  if (i < 6) writePNG(`test-output/identify-sample-${i + 1}-${e.fullName.replace(/[^A-Za-z0-9]+/g, '_')}.png`, photo.data, photo.width, photo.height);
  const det = detectGlyphs(photo.data, photo.width, photo.height);
  if (process.env.FIT !== '0') det.glyphs = fitGlyphsToText(det, det.glyphs, TEXT);
  const labels = labelsFromText(det.glyphs, TEXT);
  if (det.glyphs.length === [...TEXT].filter((c) => c !== ' ').length) segOK++;
  const q = det.glyphs.map((gl, k) => ({ ...glyphQuery(det, gl), ch: LABEL ? labels[k] : null }));
  const r = rankFonts(q, entries, { limit: 244 });
  const rank = r.findIndex((x) => x.entry === e);
  const frank = r.findIndex((x) => x.entry.family === e.family);
  if (rank === 0) top1++; if (rank >= 0 && rank < 5) top5++; if (frank === 0) fam1++; if (frank >= 0 && frank < 5) fam5++;
  if (rank !== 0) fails.push(`${e.fullName} -> #${rank + 1} (got ${r[0].entry.fullName}) glyphs=${det.glyphs.length}`);
}
console.log(`text="${TEXT}" size=${SIZE} blur=${BLUR} noise=${NOISE} label=${LABEL}`);
console.log(`exact top1 ${top1}/40  top5 ${top5}/40 | family top1 ${fam1}/40 top5 ${fam5}/40 | segmentation ok ${segOK}/40`);
console.log(fails.join('\n'));
