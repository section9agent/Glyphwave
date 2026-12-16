// Glyphwave core: rank fonts by how well they match glyphs found in an image.
import { prepare, shapeDistance, makeSignature, SIG } from './signature.mjs';
import { makeGray, resampleArea, edt } from './raster.mjs';
import { SIG_CHARS } from './charsets.mjs';

const prepCache = new WeakMap();
function prepFontChar(entry, ch) {
  let m = prepCache.get(entry);
  if (!m) { m = {}; prepCache.set(entry, m); }
  if (!m[ch]) m[ch] = prepare(entry.chars[ch].sig);
  return m[ch];
}

// query: [{ ch: 'A' | null, sig: Uint8Array, w, h }]  (w,h in image pixels)
// entries: font index entries. Returns sorted [{ entry, score, shape, prop, matched }]
export function rankFonts(query, entries, { limit = 30, onProgress = null } = {}) {
  const isWord = (q) => q.ch && [...q.ch].length > 1;
  const labeled = query.filter((q) => q.ch && !isWord(q) && SIG_CHARS.includes(q.ch));
  const words = query.filter(isWord);
  const unlabeled = query.filter((q) => !q.ch || (!isWord(q) && !SIG_CHARS.includes(q.ch)));
  const qprep = query.map((q) => prepare(q.sig));
  const qIdx = new Map(query.map((q, i) => [q, i]));
  const results = [];
  const meanQH = labeled.length ? labeled.reduce((s, q) => s + q.h, 0) / labeled.length : 1;
  entries.forEach((entry, ei) => {
    if (onProgress && ei % 50 === 0) onProgress(ei / entries.length);
    let shapeSum = 0, n = 0, missing = 0;
    // shape term for labeled glyphs
    const pairs = [];
    for (const q of labeled) {
      const fc = entry.chars[q.ch];
      if (!fc) { missing++; continue; }
      shapeSum += shapeDistance(qprep[qIdx.get(q)], prepFontChar(entry, q.ch));
      n++;
      pairs.push([q, fc]);
    }
    // joined letters labeled with several characters (script fonts): compare a mock-up word
    for (const q of words) {
      const ws = wordSignature(entry, q.ch);
      if (!ws) { missing++; continue; }
      if (!q._strip) q._strip = makeStrip(q.crop);
      shapeSum += stripDistance(q._strip, ws);
      n++;
    }
    // unlabeled glyphs: best matching character in this font (weaker evidence)
    let unSum = 0, un = 0;
    if (unlabeled.length && unlabeled.length <= 40) {
      const keys = Object.keys(entry.chars);
      for (const q of unlabeled) {
        let best = Infinity;
        for (const ch of keys) {
          const d = shapeDistance(qprep[qIdx.get(q)], prepFontChar(entry, ch));
          if (d < best) best = d;
        }
        unSum += best; un++;
      }
    }
    // proportion term: relative heights and widths between labeled glyphs
    let prop = 0;
    if (pairs.length >= 2) {
      const meanFH = pairs.reduce((s, [, fc]) => s + (fc.bbox[3] - fc.bbox[1]), 0) / pairs.length;
      for (const [q, fc] of pairs) {
        const fh = Math.max(1, fc.bbox[3] - fc.bbox[1]), fw = Math.max(1, fc.bbox[2] - fc.bbox[0]);
        prop += Math.abs(Math.log((q.h / meanQH) / (fh / meanFH)));
        prop += 0.5 * Math.abs(Math.log((q.w / meanQH) / (fw / meanFH)));
      }
      prop /= pairs.length;
    }
    if (!n && !un) return;
    const shape = n ? shapeSum / n : unSum / un;
    const shapeMix = n && un ? (shapeSum + 0.5 * unSum) / (n + 0.5 * un) : shape;
    const coverPen = (labeled.length + words.length) ? 3 * (missing / (labeled.length + words.length)) : 0;
    const score = shapeMix + 4 * prop + coverPen;
    results.push({ entry, score, shape: shapeMix, prop, matched: n, missing });
  });
  results.sort((a, b) => a.score - b.score);
  return results.slice(0, limit);
}

// Guess which character each glyph is, by nearest neighbours across the font index.
// Returns for each query glyph: [{ ch, score }] best few guesses.
export function guessChars(query, entries, { top = 3, maxFonts = 200 } = {}) {
  const pool = entries.slice(0, maxFonts);
  return query.map((q) => {
    const qp = prepare(q.sig);
    const best = {};
    for (const e of pool) for (const ch of Object.keys(e.chars)) {
      const d = shapeDistance(qp, prepFontChar(e, ch));
      if (best[ch] == null || d < best[ch]) best[ch] = d;
    }
    // case resolution hint: relative size is handled by caller
    return Object.entries(best).sort((a, b) => a[1] - b[1]).slice(0, top).map(([ch, score]) => ({ ch, score }));
  });
}

const wordCache = new WeakMap();
// Build an approximate picture of a word in a font from its per-letter signatures and metrics.
export function wordSignature(entry, word) {
  let m = wordCache.get(entry);
  if (!m) { m = {}; wordCache.set(entry, m); }
  if (m[word]) return m[word];
  const chars = [...word];
  if (chars.some((c) => !entry.chars[c] && c !== ' ')) return null;
  const k = 64 / entry.upm; // pixels per font unit
  let x = 0; const placed = [];
  let minY = Infinity, maxY = -Infinity;
  for (const c of chars) {
    if (c === ' ') { x += entry.upm * 0.3; continue; }
    const fc = entry.chars[c];
    placed.push({ fc, x });
    minY = Math.min(minY, fc.bbox[1]); maxY = Math.max(maxY, fc.bbox[3]);
    x += fc.adv;
  }
  const W = Math.ceil(x * k) + 8, H = Math.ceil((maxY - minY) * k) + 8;
  const img = makeGray(W, H);
  for (const { fc, x: px } of placed) {
    const [bx0, by0, bx1, by1] = fc.bbox;
    const bw = (bx1 - bx0) * k, bh = (by1 - by0) * k, side = Math.max(bw, bh);
    const left = (px + bx0) * k + 4 - (side - bw) / 2, top = (maxY - by1) * k + 4 - (side - bh) / 2;
    for (let yy = Math.max(0, Math.floor(top)); yy < Math.min(H, Math.ceil(top + side)); yy++) {
      for (let xx = Math.max(0, Math.floor(left)); xx < Math.min(W, Math.ceil(left + side)); xx++) {
        const sx = Math.floor(((xx + 0.5 - left) / side) * SIG), sy = Math.floor(((yy + 0.5 - top) / side) * SIG);
        if (sx < 0 || sy < 0 || sx >= SIG || sy >= SIG) continue;
        const v = fc.sig[sy * SIG + sx] / 255;
        const o = yy * W + xx;
        if (v > img.data[o]) img.data[o] = v;
      }
    }
  }
  m[word] = makeStrip(img);
  return m[word];
}

const STRIP_H = 32;
// Height-normalised picture of a wide shape (a whole word), plus its distance transform.
export function makeStrip(gray) {
  const { width: w, height: h, data } = gray;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[y * w + x] > 0.25) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const W = Math.max(4, Math.min(512, Math.round(STRIP_H * bw / bh)));
  return { W, aspect: bw / bh, g: resampleArea(gray, x0, y0, bw, bh, W, STRIP_H) };
}

function stripAt(strip, W) {
  if (strip['w' + W]) return strip['w' + W];
  const g = W === strip.W ? strip.g : resampleArea(strip.g, 0, 0, strip.W, STRIP_H, W, STRIP_H);
  const dt = edt(W, STRIP_H, (i) => g.data[i] >= 0.4);
  return (strip['w' + W] = { g, dt });
}

export function stripDistance(a, b) {
  const W = a.W; // compare at the query's width
  const A = stripAt(a, W), B = stripAt(b, W);
  let sa = 0, wa = 0, sb = 0, wb = 0;
  for (let i = 0; i < A.g.data.length; i++) {
    const va = A.g.data[i], vb = B.g.data[i];
    if (va > 0.05) { sa += va * B.dt[i]; wa += va; }
    if (vb > 0.05) { sb += vb * A.dt[i]; wb += vb; }
  }
  // distances are in strip pixels (height 32); scale to roughly match the 32-grid glyph metric
  const cham = ((wa ? sa / wa : 10) + (wb ? sb / wb : 10));
  return cham + 3 * Math.abs(Math.log(a.aspect / b.aspect));
}
