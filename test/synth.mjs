// Test helpers: render text with a font into an RGBA image, add blur/noise, write PNGs.
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { parseFontBuffer } from '../src/core/fontIndex.mjs';
import { flatten, glyphCommands, scaleCmd, fillPolys } from '../src/core/pathRaster.mjs';
import { gaussBlur } from '../src/core/raster.mjs';

export function loadFont(path, face = 0) { return parseFontBuffer(fs.readFileSync(path), face); }

// Returns Gray (1 = ink) with the text rendered at `size` px per em, with margins.
export function renderText(font, text, size, { margin = 20, tracking = 0, slant = 0, lineGap = 1.25 } = {}) {
  const s = size / font.unitsPerEm;
  const lines = text.split('\n');
  const cmdsAll = [];
  let maxW = 0;
  const asc = font.ascender * s, desc = -font.descender * s;
  lines.forEach((line, li) => {
    let x = 0;
    const baseline = asc + li * size * lineGap;
    for (const ch of line) {
      const g = font.charToGlyph(ch);
      const cmds = glyphCommands(g).map((c) => scaleCmd(c, s, -s, x, baseline));
      cmdsAll.push(...cmds);
      x += (g.advanceWidth || font.unitsPerEm * 0.5) * s + tracking;
    }
    maxW = Math.max(maxW, x);
  });
  const W = Math.ceil(maxW + 2 * margin + Math.abs(slant) * size), H = Math.ceil(asc + desc + (lines.length - 1) * size * lineGap + 2 * margin);
  const polys = flatten(cmdsAll, 0.2);
  const data = fillPolys(polys, W, H, {
    transform: (x, y) => [x + margin + slant * (H - margin - y), y + margin],
  });
  return { width: W, height: H, data };
}

// Gray ink -> RGBA "photo-ish" image: ink colour on paper colour, blur, noise.
export function toPhoto(gray, { blur = 0, noise = 0, ink = [20, 24, 40], paper = [238, 232, 220], seed = 1 } = {}) {
  const g = blur ? gaussBlur(gray, blur) : gray;
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const out = new Uint8ClampedArray(g.width * g.height * 4);
  for (let i = 0; i < g.data.length; i++) {
    const a = Math.min(1, g.data[i]);
    for (let c = 0; c < 3; c++) out[i * 4 + c] = paper[c] * (1 - a) + ink[c] * a + (rnd() - 0.5) * 2 * noise;
    out[i * 4 + 3] = 255;
  }
  return { width: g.width, height: g.height, data: out };
}

export function writePNG(path, rgba, w, h) {
  const png = new PNG({ width: w, height: h });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  fs.writeFileSync(path, PNG.sync.write(png));
}

export function readPNG(path) {
  const png = PNG.sync.read(fs.readFileSync(path));
  return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
}

export function grayToRGBA(gray, color = [0, 0, 0]) {
  const out = new Uint8ClampedArray(gray.width * gray.height * 4);
  for (let i = 0; i < gray.data.length; i++) {
    out[i * 4] = color[0]; out[i * 4 + 1] = color[1]; out[i * 4 + 2] = color[2];
    out[i * 4 + 3] = Math.round(Math.min(1, gray.data[i]) * 255);
  }
  return out;
}
