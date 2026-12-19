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
  const alpha = edgeAlpha(rgba, w, h, bg, alphaOf, tolerance + softness, keepMask);
  for (let i = 0, p = 0; p < w * h; i += 4, p++) {
    const a = alpha[p];
    const srcA = rgba[i + 3] / 255;
    out[i + 3] = Math.round(a * srcA * 255);
    if (a > 0 && a < 1) {
      // un-mix the background colour from semi-transparent edge pixels
      for (let c = 0; c < 3; c++) out[i + c] = Math.max(0, Math.min(255, (rgba[i + c] - (1 - a) * bg[c]) / a));
    }
  }
  return { data: out, bg };
}

// Work out how see-through each edge pixel really is. A pixel on the edge of a dark outline is a
// mix of the outline colour and the background, so it is matched against the solid colours
// close to it: if it sits on the line between one of them and the background, its alpha is how
// far along that line it is. This stops pale rims (left-over background) around dark letters.
function edgeAlpha(rgba, w, h, bg, alphaOf, solidD, keepMask) {
  const n = w * h, R = 2;
  const alpha = new Float32Array(n);
  const matched = new Float32Array(n);
  const removed = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    alpha[p] = keepMask && keepMask[p] ? 1 : alphaOf[p];
    removed[p] = keepMask ? (keepMask[p] ? 0 : 1) : (alphaOf[p] < 1 ? 1 : 0);
  }
  // pixels near removed background
  const near = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!removed[y * w + x]) continue;
    for (let dy = -R; dy <= R; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let dx = -R; dx <= R; dx++) { const xx = x + dx; if (xx >= 0 && xx < w) near[yy * w + xx] = 1; } }
  }
  const b0 = bg[0], b1 = bg[1], b2 = bg[2];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!near[p] || alphaOf[p] <= 0) continue;
    if (keepMask && keepMask[p] && alphaOf[p] < 1 && !removedNeighbour(removed, w, h, x, y)) continue;
    const i = p * 4;
    const c0 = rgba[i] - b0, c1 = rgba[i + 1] - b1, c2 = rgba[i + 2] - b2;
    let best = -1, bestLen = 0;
    for (let dy = -R; dy <= R; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let dx = -R; dx <= R; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue;
        const q = yy * w + xx, j = q * 4;
        const f0 = rgba[j] - b0, f1 = rgba[j + 1] - b1, f2 = rgba[j + 2] - b2;
        const len2 = f0 * f0 + f1 * f1 + f2 * f2;
        if (len2 < solidD * solidD || len2 <= bestLen) continue;
        const t = (c0 * f0 + c1 * f1 + c2 * f2) / len2;
        if (t < 0 || t > 1.04) continue;
        const r0 = c0 - t * f0, r1 = c1 - t * f1, r2 = c2 - t * f2;
        const res = Math.sqrt(r0 * r0 + r1 * r1 + r2 * r2);
        if (res > Math.max(14, 0.12 * Math.sqrt(len2) * t + 8)) continue;
        best = Math.min(1, t); bestLen = len2;
      } }
    if (best >= 0) { alpha[p] = keepMask && keepMask[p] && !removedNeighbour(removed, w, h, x, y) ? 1 : best; matched[p] = bestLen; }
  }
  wideGlow(rgba, w, h, bg, alphaOf, solidD, keepMask, removed, alpha, matched);
  return alpha;
}

// A soft glow can fade over many pixels, further than the close look above reaches. Those pixels
// are matched against the main solid colours of the whole picture instead, so a glow drawn on a
// dark background comes out as a see-through glow rather than a dark rim.
function wideGlow(rgba, w, h, bg, alphaOf, solidD, keepMask, removed, alpha, matched) {
  const n = w * h, REACH = 40;
  // how far each pixel is from removed background (city-block, capped)
  const dist = new Uint8Array(n).fill(255);
  for (let p = 0; p < n; p++) if (removed[p]) dist[p] = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x; let d = dist[p];
    if (x > 0 && dist[p - 1] + 1 < d) d = dist[p - 1] + 1;
    if (y > 0 && dist[p - w] + 1 < d) d = dist[p - w] + 1;
    dist[p] = d;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const p = y * w + x; let d = dist[p];
    if (x < w - 1 && dist[p + 1] + 1 < d) d = dist[p + 1] + 1;
    if (y < h - 1 && dist[p + w] + 1 < d) d = dist[p + w] + 1;
    dist[p] = d;
  }
  // the picture's main solid colours
  const buckets = new Map();
  const b0 = bg[0], b1 = bg[1], b2 = bg[2];
  for (let p = 0; p < n; p += 2) {
    if (alphaOf[p] < 1) continue;
    const i = p * 4, f0 = rgba[i] - b0, f1 = rgba[i + 1] - b1, f2 = rgba[i + 2] - b2;
    if (f0 * f0 + f1 * f1 + f2 * f2 < solidD * solidD * 2.2) continue;
    const k = ((rgba[i] >> 4) << 8) | ((rgba[i + 1] >> 4) << 4) | (rgba[i + 2] >> 4);
    const e = buckets.get(k) || [0, 0, 0, 0];
    e[0] += rgba[i]; e[1] += rgba[i + 1]; e[2] += rgba[i + 2]; e[3]++;
    buckets.set(k, e);
  }
  const pal = [...buckets.values()].filter((e) => e[3] >= 8).sort((a, b) => b[3] - a[3]).slice(0, 12)
    .map((e) => [e[0] / e[3] - b0, e[1] / e[3] - b1, e[2] / e[3] - b2]);
  if (!pal.length) return;
  for (let p = 0; p < n; p++) {
    if (alphaOf[p] <= 0 || dist[p] > REACH) continue;
    if (keepMask && keepMask[p] && dist[p] > 2) continue;
    const i = p * 4, c0 = rgba[i] - b0, c1 = rgba[i + 1] - b1, c2 = rgba[i + 2] - b2;
    // the strongest colour this pixel is a fade of (a closer match from the look above must be beaten clearly)
    let best = -1, bestLen = matched[p] * 1.15;
    for (const f of pal) {
      const len2 = f[0] * f[0] + f[1] * f[1] + f[2] * f[2];
      if (len2 <= bestLen) continue;
      const t = (c0 * f[0] + c1 * f[1] + c2 * f[2]) / len2;
      if (t <= 0 || t > 1.04) continue;
      const r0 = c0 - t * f[0], r1 = c1 - t * f[1], r2 = c2 - t * f[2];
      const res = Math.sqrt(r0 * r0 + r1 * r1 + r2 * r2);
      if (res > Math.max(12, 0.1 * Math.sqrt(len2) * t + 6)) continue;
      best = Math.min(1, t); bestLen = len2;
    }
    if (best >= 0) alpha[p] = best;
  }
}

function removedNeighbour(removed, w, h, x, y) {
  for (let dy = -2; dy <= 2; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue;
    for (let dx = -2; dx <= 2; dx++) { const xx = x + dx; if (xx >= 0 && xx < w && removed[yy * w + xx]) return true; } }
  return false;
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
  const { ink, darkText } = inkFromLuminance(lum, {});
  const mask = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    if (grid.lineMask[p]) cut[p * 4 + 3] = 0;
    mask[p] = cut[p * 4 + 3] / 255 >= alphaThreshold ? 1 : 0;
  }
  const r = glyphsFromGrid(grid, mask, ink.data);
  return { grid, lum, darkText, ...r };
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
