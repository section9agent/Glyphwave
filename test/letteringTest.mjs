import fs from 'node:fs';
import { loadFont, renderText, writePNG } from './synth.mjs';
import { removeBackground, findSheetGlyphs, cutGlyph, sheetMetrics, layoutText, renderLayout, DEFAULT_SHEET_ORDER } from '../src/core/lettering.mjs';
const fontFile = process.argv[2] || 'fonts/bundled/Monoton-Regular.ttf';
const name = process.argv[3] || 'monoton';
const font = loadFont(fontFile);
const sheetText = 'ABCDEFGHIJKLM\nNOPQRSTUVWXYZ\nabcdefghijklm\nnopqrstuvwxyz\n0123456789';
const g = renderText(font, sheetText, 90, { tracking: 30, lineGap: 1.5, margin: 40 });
// colour it: synthwave gradient letters on a cream paper background with some noise
const W = g.width, H = g.height, rgba = new Uint8ClampedArray(W * H * 4);
let seed = 3; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = y * W + x, a = g.data[i];
  const t = (y % 135) / 135; // gradient restarts each row band
  const ink = [255 * (1 - t) + 40 * t, 60 * (1 - t) + 220 * t, 200 * (1 - t) + 255 * t];
  const paper = [246 + (rnd() - 0.5) * 8, 240 + (rnd() - 0.5) * 8, 228 + (rnd() - 0.5) * 8];
  for (let c = 0; c < 3; c++) rgba[i * 4 + c] = paper[c] * (1 - a) + ink[c] * a;
  rgba[i * 4 + 3] = 255;
}
writePNG(`test-output/lettering-sheet-${name}.png`, rgba, W, H);
const { data: cut, bg } = removeBackground(rgba, W, H, { tolerance: 30, softness: 60 });
writePNG(`test-output/lettering-sheet-${name}-background-removed.png`, cut, W, H);
const chars = [...DEFAULT_SHEET_ORDER];
const glyphs = findSheetGlyphs(cut, W, H, { mode: 'auto', expected: DEFAULT_SHEET_ORDER });
console.log('bg', bg.map(Math.round), 'found', glyphs.length, 'expected', chars.length);
const m = sheetMetrics(glyphs, chars);
const set = { capHeight: m.capHeight, gap: 4, glyphs: {} };
const images = {};
glyphs.forEach((gl, i) => {
  const ch = chars[i]; if (!ch) return;
  const c = cutGlyph(cut, W, H, gl, 0);
  images[ch] = c;
  set.glyphs[ch] = { width: c.width, height: c.height, descent: m.per[i].descent };
});
const lay = layoutText(set, 'Glyphwave\nSynthwave 1986', { scale: 1, align: 'center' });
const out = renderLayout(lay, images);
writePNG(`test-output/lettering-output-${name}.png`, out.data, out.width, out.height);
let transparent = 0; for (let i = 3; i < out.data.length; i += 4) if (out.data[i] === 0) transparent++;
console.log('output', out.width + 'x' + out.height, 'transparent pixels', (100 * transparent / (out.width * out.height)).toFixed(1) + '%', 'capHeight', m.capHeight);
