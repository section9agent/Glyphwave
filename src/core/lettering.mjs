// Glyphwave core: turn a sheet of drawn letters into a reusable "letter set", and lay out text.
import { connectedComponents, blobsToGlyphs, orderReading } from './components.mjs';
import { fitGlyphsToText } from './detect.mjs';
import { makeGray, luminance, inkFromLuminance } from './raster.mjs';
import { findGrid, glyphsFromGrid } from './grid.mjs';
import { BASELINE_CHARS, DESCENDERS, X_HEIGHT_CHARS } from './charsets.mjs';

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Background colour guess: the most common colour in a band along the image border. The band is
// a few pixels deep so a thin frame or ruled line drawn on the very edge doesn't win.
export function guessBackground(rgba, w, h) {
  const depth = Math.max(3, Math.round(Math.min(w, h) * 0.03));
  const ring = [];
  const step = Math.max(1, Math.round((2 * (w + h) * depth) / 40000));
  for (let y = 0; y < h; y += (y < depth || y >= h - depth) ? 1 : 1) {
    const edgeRow = y < depth || y >= h - depth;
    if (edgeRow) { for (let x = 0; x < w; x += step) ring.push((y * w + x) * 4); }
    else { for (let x = 0; x < depth; x += step) { ring.push((y * w + x) * 4); ring.push((y * w + w - 1 - x) * 4); } }
  }
  const counts = new Map();
  for (const i of ring) {
    const key = rgba[i + 3] < 128 ? 'transparent' : `${rgba[i] >> 3},${rgba[i + 1] >> 3},${rgba[i + 2] >> 3}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let best = null, bc = -1;
  for (const [k, c] of counts) if (c > bc) { bc = c; best = k; }
  if (best === 'transparent') return null;
  // average the actual colours in that bucket
  const [r5, g5, b5] = best.split(',').map(Number);
  let r = 0, g = 0, b = 0, n = 0;
  for (const i of ring) if (rgba[i + 3] >= 128 && (rgba[i] >> 3) === r5 && (rgba[i + 1] >> 3) === g5 && (rgba[i + 2] >> 3) === b5) { r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++; }
  return [r / n, g / n, b / n];
}

// Remove a solid-ish background colour. tolerance/softness are colour distances (0..441).
// Returns a new RGBA buffer with alpha, and colours cleaned of background fringe.
// mode 'flood' only removes background connected to the image border (keeps inner holes' fill
// if it matches, e.g. white inside a letter); mode 'color' removes that colour everywhere.
export function removeBackground(rgba, w, h, { color = null, tolerance = 40, softness = 40, mode = 'color' } = {}) {
  const bg = color || guessBackground(rgba, w, h);
  const out = new Uint8ClampedArray(rgba.length);
  out.set(rgba);
  if (!bg) return { data: out, bg: null };
  const alphaOf = new Float32Array(w * h);
  for (let i = 0, p = 0; p < w * h; i += 4, p++) {
    const d = Math.hypot(rgba[i] - bg[0], rgba[i + 1] - bg[1], rgba[i + 2] - bg[2]);
    alphaOf[p] = d <= tolerance ? 0 : d >= tolerance + softness ? 1 : (d - tolerance) / Math.max(1, softness);
  }
  let keepMask = null;
  if (mode === 'flood') {
    // background = low-alpha pixels reachable from the border
    keepMask = new Uint8Array(w * h).fill(1);
    const stack = [];
    const seed = (p) => { if (keepMask[p] && alphaOf[p] < 0.5) { keepMask[p] = 0; stack.push(p); } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p - x) / w;
      if (x > 0) seed(p - 1); if (x < w - 1) seed(p + 1); if (y > 0) seed(p - w); if (y < h - 1) seed(p + w);
    }
  }
  for (let i = 0, p = 0; p < w * h; i += 4, p++) {
    const a = keepMask && keepMask[p] ? 1 : alphaOf[p];
    const srcA = rgba[i + 3] / 255;
    const A = a * srcA;
    out[i + 3] = Math.round(A * 255);
    if (a > 0 && a < 1) {
      // un-mix the background colour from semi-transparent edge pixels
      for (let c = 0; c < 3; c++) out[i + c] = Math.max(0, Math.min(255, (rgba[i + c] - (1 - a) * bg[c]) / a));
    }
  }
  return { data: out, bg };
}

// Find letter boxes on a sheet that already has transparency.
// mode 'auto' = separate blobs; mode 'grid' = fixed rows x cols cells.
export function findSheetGlyphs(rgba, w, h, { mode = 'auto', rows = 4, cols = 13, alphaThreshold = 0.35, expected = null } = {}) {
  const mask = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) mask[p] = rgba[p * 4 + 3] / 255 >= alphaThreshold ? 1 : 0;
  if (mode === 'grid') {
    const out = [];
    const cw = w / cols, ch = h / rows;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const cx0 = Math.round(c * cw), cy0 = Math.round(r * ch), cx1 = Math.round((c + 1) * cw), cy1 = Math.round((r + 1) * ch);
      let x0 = cx1, y0 = cy1, x1 = -1, y1 = -1, area = 0;
      for (let y = cy0; y < cy1; y++) for (let x = cx0; x < cx1; x++) if (mask[y * w + x]) {
        area++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      if (area < 4) continue;
      out.push({ id: r * cols + c, x0, y0, x1: x1 + 1, y1: y1 + 1, area, line: r, cell: { x0: cx0, y0: cy0, x1: cx1, y1: cy1 } });
    }
    return out;
  }
  const { comps, labels } = connectedComponents(mask, w, h);
  let glyphs = blobsToGlyphs(comps);
  if (expected) {
    const ink = makeGray(w, h);
    for (let p = 0; p < w * h; p++) ink.data[p] = rgba[p * 4 + 3] / 255;
    glyphs = fitGlyphsToText({ width: w, height: h, mask, labels, ink }, glyphs, expected);
  }
  return glyphs;
}

// A character-map sheet with ruled cells. orig = the picture before the background was removed
// (used to find the lines and to tell letters from the lighter printed labels), cut = after.
// Erases the ruled lines from cut. Returns null when there is no grid.
export function findGridSheet(orig, cut, w, h, { alphaThreshold = 0.35 } = {}) {
  const lum = luminance(orig, w, h);
  const grid = findGrid(lum);
  if (!grid) return null;
  const { ink } = inkFromLuminance(lum, {});
  const mask = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    if (grid.lineMask[p]) cut[p * 4 + 3] = 0;
    mask[p] = cut[p * 4 + 3] / 255 >= alphaThreshold ? 1 : 0;
  }
  const r = glyphsFromGrid(grid, mask, ink.data);
  return { grid, ...r };
}

// Cut one glyph out of the sheet as its own RGBA image (only pixels inside its box / cell).
export function cutGlyph(rgba, w, h, g, pad = 1) {
  const x0 = Math.max(0, g.x0 - pad), y0 = Math.max(0, g.y0 - pad);
  const x1 = Math.min(w, g.x1 + pad), y1 = Math.min(h, g.y1 + pad);
  const cw = x1 - x0, chh = y1 - y0;
  const data = new Uint8ClampedArray(cw * chh * 4);
  for (let y = 0; y < chh; y++) {
    const src = ((y0 + y) * w + x0) * 4;
    data.set(rgba.subarray(src, src + cw * 4), y * cw * 4);
  }
  return { data, width: cw, height: chh, ox: x0, oy: y0 };
}

// Work out a baseline for each line of the sheet from the letters on it, and return per-glyph
// metrics: how far each glyph's bottom sits below (positive) or above the baseline.
export function sheetMetrics(glyphs, chars) {
  const lines = {};
  glyphs.forEach((g, i) => { (lines[g.line ?? 0] ||= []).push({ g, ch: chars[i] }); });
  const baseline = {};
  for (const [li, arr] of Object.entries(lines)) {
    const flat = arr.filter((a) => a.ch && BASELINE_CHARS.has(a.ch)).map((a) => a.g.y1);
    const any = arr.filter((a) => !a.ch || !DESCENDERS.has(a.ch)).map((a) => a.g.y1);
    baseline[li] = median(flat) ?? median(any) ?? Math.max(...arr.map((a) => a.g.y1));
  }
  const caps = [], xs = [], gaps = [];
  glyphs.forEach((g, i) => {
    const ch = chars[i]; if (!ch) return;
    const b = baseline[g.line ?? 0];
    if (/[A-Z0-9]/.test(ch) && BASELINE_CHARS.has(ch)) caps.push(b - g.y0);
    if (X_HEIGHT_CHARS.has(ch)) xs.push(b - g.y0);
  });
  const capHeight = median(caps) ?? median(xs.map((x) => x * 1.4)) ?? median(glyphs.map((g) => g.y1 - g.y0)) ?? 10;
  const per = glyphs.map((g, i) => ({ descent: g.y1 - baseline[g.line ?? 0] }));
  for (const arr of Object.values(lines)) {
    const sorted = [...arr].sort((a, b) => a.g.x0 - b.g.x0);
    for (let i = 1; i < sorted.length; i++) { const gp = sorted[i].g.x0 - sorted[i - 1].g.x1; if (gp > 0 && gp < capHeight * 0.6) gaps.push(gp); }
  }
  return { baseline, capHeight, xHeight: median(xs), per, gap: median(gaps) };
}

// Lay out text with a letter set.
// set: { capHeight, glyphs: { [ch]: { width, height, descent, adjust: {dx, dy, spacing} } } }
// opts: { scale, tracking (px at scale 1), wordSpace (fraction of cap height), lineHeight
//         (multiple of cap height), align: 'left'|'center'|'right', fallbackCase }
// Returns { width, height, items: [{ ch, x, y, w, h }] } in output pixels (y = top of glyph image).
export function layoutText(set, text, opts = {}) {
  const { scale = 1, tracking = 0, wordSpace = 0.45, lineHeight = 1.6, align = 'left', fallbackCase = true, padding = null } = opts;
  const cap = set.capHeight * scale;
  const pad = padding != null ? padding : Math.round(cap * 0.25);
  const lines = text.split('\n');
  const laid = [];
  let maxW = 0, maxDesc = 0, maxAbove = cap;
  for (const line of lines) {
    let x = 0; const items = [];
    for (const raw of line) {
      if (raw === ' ' || raw === '\t') { x += cap * wordSpace * (raw === '\t' ? 4 : 1) + tracking * scale; continue; }
      let ch = raw;
      let g = set.glyphs[ch];
      if (!g && fallbackCase) { const alt = ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase(); if (set.glyphs[alt]) { ch = alt; g = set.glyphs[alt]; } }
      if (!g) { x += cap * wordSpace; continue; }
      const adj = g.adjust || {};
      const w = g.width * scale, h = g.height * scale;
      const dy = (adj.dy || 0) * scale;
      const top = -(h - g.descent * scale) + dy; // relative to baseline (y down)
      items.push({ ch, x: x + (adj.dx || 0) * scale, top, w, h });
      maxDesc = Math.max(maxDesc, top + h);
      maxAbove = Math.max(maxAbove, -top);
      x += w + (tracking + (adj.spacing || 0) + (set.gap || 0)) * scale;
    }
    if (items.length) x -= (tracking + (set.gap || 0)) * scale; // no trailing space after last glyph
    laid.push({ items, width: Math.max(0, x) });
    maxW = Math.max(maxW, x);
  }
  const lineStep = cap * lineHeight;
  const firstBaseline = pad + maxAbove;
  const height = Math.ceil(firstBaseline + (lines.length - 1) * lineStep + maxDesc + pad);
  const width = Math.ceil(maxW + 2 * pad);
  const out = [];
  laid.forEach((L, li) => {
    const off = align === 'center' ? (maxW - L.width) / 2 : align === 'right' ? maxW - L.width : 0;
    const base = firstBaseline + li * lineStep;
    for (const it of L.items) out.push({ ch: it.ch, x: pad + off + it.x, y: base + it.top, w: it.w, h: it.h });
  });
  return { width: Math.max(1, width), height: Math.max(1, height), items: out };
}

// Composite a layout into an RGBA buffer (premultiplied-correct "over"), for tests and export
// without a canvas. glyphImages: { [ch]: { data, width, height } } at scale 1.
export function renderLayout(layout, glyphImages) {
  const { width: W, height: H } = layout;
  const acc = new Float32Array(W * H * 4); // premultiplied
  for (const it of layout.items) {
    const img = glyphImages[it.ch]; if (!img) continue;
    const sx = img.width / it.w, sy = img.height / it.h;
    const x0 = Math.floor(it.x), y0 = Math.floor(it.y), x1 = Math.ceil(it.x + it.w), y1 = Math.ceil(it.y + it.h);
    for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
      const u = (x + 0.5 - it.x) * sx - 0.5, v = (y + 0.5 - it.y) * sy - 0.5;
      const px = sampleRGBA(img, u, v);
      const o = (y * W + x) * 4, a = px[3];
      for (let c = 0; c < 3; c++) acc[o + c] = px[c] * a + acc[o + c] * (1 - a);
      acc[o + 3] = a + acc[o + 3] * (1 - a);
    }
  }
  const out = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const a = acc[i * 4 + 3];
    out[i * 4 + 3] = Math.round(a * 255);
    if (a > 0) for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(acc[i * 4 + c] / a);
  }
  return { data: out, width: W, height: H };
}

function sampleRGBA(img, u, v) {
  const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
  const res = [0, 0, 0, 0];
  const wts = [[x0, y0, (1 - fx) * (1 - fy)], [x0 + 1, y0, fx * (1 - fy)], [x0, y0 + 1, (1 - fx) * fy], [x0 + 1, y0 + 1, fx * fy]];
  let aSum = 0;
  for (const [x, y, wgt] of wts) {
    if (x < 0 || y < 0 || x >= img.width || y >= img.height || !wgt) continue;
    const o = (y * img.width + x) * 4, a = img.data[o + 3] / 255;
    for (let c = 0; c < 3; c++) res[c] += img.data[o + c] / 255 * a * wgt;
    aSum += a * wgt;
  }
  // res holds premultiplied 0..1 colour; return straight colour 0..255 and alpha 0..1
  if (aSum > 0) for (let c = 0; c < 3; c++) res[c] = (res[c] / aSum) * 255;
  return [res[0], res[1], res[2], aSum];
}

export const DEFAULT_SHEET_ORDER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
