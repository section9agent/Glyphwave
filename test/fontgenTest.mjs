import fs from 'node:fs'; import v8 from 'node:v8';
import { createRequire } from 'node:module';
import { loadFont, renderText, toPhoto, writePNG, grayToRGBA } from './synth.mjs';
import { detectGlyphs, glyphQuery, labelsFromText, fitGlyphsToText } from '../src/core/detect.mjs';
import { rankFonts } from '../src/core/identify.mjs';
import { generateFont } from '../src/core/fontgen.mjs';
import { parseFontBuffer } from '../src/core/fontIndex.mjs';
import { glyphCrop } from '../src/core/components.mjs';
const require = createRequire(import.meta.url);
const entries = v8.deserialize(fs.readFileSync('/tmp/gw-index.bin'));
const [srcName, TEXT, outName] = [process.argv[2], process.argv[3] || 'Hamburgefonstiv', process.argv[4] || 'test'];
const src = entries.find((e) => e.fullName.startsWith(srcName));
const photo = toPhoto(renderText(loadFont(src.file, src.face), TEXT, 110, { tracking: 4 }), { blur: 0.7, noise: 6 });
writePNG(`test-output/fontmaker-input-${outName}.png`, photo.data, photo.width, photo.height);
const det = detectGlyphs(photo.data, photo.width, photo.height);
det.glyphs = fitGlyphsToText(det, det.glyphs, TEXT);
const labels = labelsFromText(det.glyphs, TEXT);
const q = det.glyphs.map((g, i) => ({ ...glyphQuery(det, g), ch: labels[i] }));
// pretend we don't have the real font: exclude its family from the candidates
const ranked = rankFonts(q, entries.filter((e) => e.family !== src.family && e.source === 'bundled'), { limit: 5 });
console.log('template candidates:', ranked.map((r) => r.entry.fullName).join(' | '));
const tEntry = ranked[0].entry;
const template = parseFontBuffer(fs.readFileSync(tEntry.file), tEntry.face);
const samples = det.glyphs.map((g, i) => ({ ch: labels[i], crop: glyphCrop(det.ink, det.labels, g, 1), x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, line: g.line }));
const t0 = Date.now();
const { font, fontTT, report, info } = generateFont(samples, template, { familyName: 'GW Test ' + outName });
console.log('generated in', Date.now() - t0, 'ms', JSON.stringify({ ...info, analysis: undefined }));
console.log('sources:', Object.entries(report).reduce((a, [c, s]) => ((a[s] = (a[s] || '') + c), a), {}));
const otf = Buffer.from(font.toArrayBuffer());
fs.writeFileSync(`test-output/${outName}.otf`, otf);
const { Font } = require('fonteditor-core');
const fe = Font.create(Buffer.from(fontTT.toArrayBuffer()), { type: 'otf' });
fs.writeFileSync(`test-output/${outName}.ttf`, Buffer.from(fe.write({ type: 'ttf', hinting: false })));
// specimen rendered from the OTF we just wrote
const gf = parseFontBuffer(otf);
const spec = renderText(gf, 'ABCDEFGHIJKLM\nNOPQRSTUVWXYZ\nabcdefghijklm\nnopqrstuvwxyz\n0123456789 &?!@#$%\nThe quick brown fox', 90);
// colour: user glyphs blue, template glyphs dark
writePNG(`test-output/fontmaker-specimen-${outName}.png`, grayToRGBA(spec, [10, 20, 60]), spec.width, spec.height);
