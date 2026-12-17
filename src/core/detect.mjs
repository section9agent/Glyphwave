// Glyphwave core: the "find the letters in this picture" pipeline.
import { luminance, inkFromLuminance, gaussBlur, otsu } from './raster.mjs';
import { connectedComponents, blobsToGlyphs, glyphCrop, splitGlyphAt, mergeTwo, orderReading } from './components.mjs';
import { makeSignature, glyphMetrics } from './signature.mjs';
import { findGrid, glyphsFromGrid } from './grid.mjs';

// Turn a picture into soft ink (0..1) and a hard mask of letter pixels.
export function inkMask(rgba, width, height, options = {}) {
  let lum = luminance(rgba, width, height);
  const raw = lum;
  if (options.smooth) lum = gaussBlur(lum, options.smooth);
  let opts = options;
  if (options.inkAmount) {
    // shift the automatic threshold so more (positive) or fewer (negative) pixels count as ink
    const first = inkFromLuminance(lum, { ...options, weak: 0 });
    const t = (options.threshold ?? otsu(lum)) + (first.darkText ? 1 : -1) * options.inkAmount;
    opts = { ...options, threshold: Math.min(0.98, Math.max(0.02, t)), polarity: first.darkText ? 'dark' : 'light' };
  }
  return { lum: raw, ...inkFromLuminance(lum, opts) };
}

// rgba: Uint8ClampedArray of the selected region (w*h*4).
// options: { threshold (0..1 or null for auto), polarity: 'auto'|'dark'|'light', minArea, smooth,
//            layout: 'auto' (look for a ruled grid first) | 'loose' | 'grid' }
export function detectGlyphs(rgba, width, height, options = {}) {
  const { lum, ink, mask, threshold, darkText } = inkMask(rgba, width, height, options);
  const layout = options.layout || 'loose';
  if (layout !== 'loose') {
    const grid = findGrid(lum);
    if (grid) {
      for (let i = 0; i < ink.data.length; i++) if (grid.lineMask[i]) ink.data[i] = 0;
      const r = glyphsFromGrid(grid, mask, ink.data);
      if (r.glyphs.length >= 2 || layout === 'grid') {
        return { width, height, ink, mask: r.mask, labels: r.labels, comps: r.comps, glyphs: r.glyphs, threshold, darkText, grid, lum, labelMask: r.labelMask };
      }
    }
  }
  const { labels, comps } = connectedComponents(mask, width, height);
  const glyphs = blobsToGlyphs(comps, { minArea: options.minArea ?? null });
  return { width, height, ink, mask, labels, comps, glyphs, threshold, darkText, grid: null, gridMissing: layout === 'grid' };
}

// Everything the matcher needs to know about one glyph.
export function glyphQuery(det, glyph) {
  const crop = glyphCrop(det.ink, det.labels, glyph, 1);
  const m = glyphMetrics(crop);
  return { sig: makeSignature(crop), w: glyph.x1 - glyph.x0, h: glyph.y1 - glyph.y0, stroke: m.stroke, crop };
}

// Assign characters from a typed string to glyphs in reading order (spaces skipped).
export function labelsFromText(glyphs, text) {
  const chars = [...text].filter((c) => !/\s/.test(c));
  return glyphs.map((g, i) => chars[i] ?? null);
}

// Best place to cut a glyph in two: the column with the least ink in its middle part.
export function bestCut(det, glyph) {
  const own = new Set(glyph.members);
  const w = glyph.x1 - glyph.x0;
  const a = glyph.x0 + Math.floor(w * 0.25), b = glyph.x1 - Math.floor(w * 0.25);
  let best = null, bestV = Infinity;
  for (let x = a; x < b; x++) {
    if (glyph.clipX0 != null && (x < glyph.clipX0 || x >= glyph.clipX1)) continue;
    let v = 0;
    for (let y = glyph.y0; y < glyph.y1; y++) {
      const i = y * det.width + x;
      if (det.mask[i] && own.has(det.labels[i]) && (glyph.clipY0 == null || (y >= glyph.clipY0 && y < glyph.clipY1))) v += det.ink.data[i];
    }
    // prefer cuts near the middle when ink is equal
    v += Math.abs(x - (glyph.x0 + w / 2)) / w * 0.5;
    if (v < bestV) { bestV = v; best = x; }
  }
  return best;
}

// When the typed text tells us how many letters there are, split joined letters or merge
// broken ones until the count matches. Returns a new glyph list in reading order.
export function fitGlyphsToText(det, glyphs, text) {
  const n = [...text].filter((c) => !/\s/.test(c)).length;
  let gs = [...glyphs];
  if (!n || !gs.length) return gs;
  const hs = gs.map((g) => g.y1 - g.y0).sort((a, b) => a - b);
  const medH = hs[Math.floor(hs.length / 2)] || 1;
  let guard = 0;
  while (gs.length < n && guard++ < n * 2) {
    let wi = -1, wr = 0;
    gs.forEach((g, i) => { const r = (g.x1 - g.x0) / medH; if (r > wr && g.x1 - g.x0 >= 4) { wr = r; wi = i; } });
    if (wi < 0) break;
    const cut = bestCut(det, gs[wi]);
    if (cut == null) break;
    const parts = splitGlyphAt(gs[wi], det.labels, det.width, cut, det.mask);
    if (parts.length < 2) break;
    gs.splice(wi, 1, ...parts);
    gs = orderReading(gs);
  }
  guard = 0;
  const maxMerges = gs.length;
  while (gs.length > n && guard++ < maxMerges) {
    let bi = -1, bg = Infinity;
    for (let i = 0; i < gs.length - 1; i++) {
      if (gs[i].line !== gs[i + 1].line) continue;
      const gap = gs[i + 1].x0 - gs[i].x1;
      // weigh small blobs as more likely to be broken-off pieces
      const smallness = Math.min(gs[i].area, gs[i + 1].area) / Math.max(gs[i].area, gs[i + 1].area);
      const v = gap + smallness * medH * 0.3;
      if (v < bg) { bg = v; bi = i; }
    }
    if (bi < 0) break;
    gs.splice(bi, 2, mergeTwo(gs[bi], gs[bi + 1]));
    gs = orderReading(gs);
  }
  return gs;
}
