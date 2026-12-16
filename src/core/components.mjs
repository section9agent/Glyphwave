// Glyphwave core: find glyphs (connected ink blobs) in a binary mask.

// 8-connected labeling. Returns { labels: Int32Array, comps: [{id,x0,y0,x1,y1,area}] }
export function connectedComponents(mask, width, height) {
  const labels = new Int32Array(width * height).fill(-1);
  const comps = [];
  const stack = new Int32Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || labels[i] !== -1) continue;
    const id = comps.length;
    let sp = 0; stack[sp++] = i; labels[i] = id;
    let x0 = width, y0 = height, x1 = -1, y1 = -1, area = 0;
    while (sp) {
      const p = stack[--sp];
      const x = p % width, y = (p - x) / width;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= width) continue;
          const q = yy * width + xx;
          if (mask[q] && labels[q] === -1) { labels[q] = id; stack[sp++] = q; }
        }
      }
    }
    comps.push({ id, x0, y0, x1: x1 + 1, y1: y1 + 1, area, members: [id] });
  }
  return { labels, comps };
}

const ovl = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

// Group blobs into glyphs: drop specks, merge stacked parts (i/j dots, : ; = % " etc).
export function blobsToGlyphs(comps, { minArea = null, mergeStacked = true } = {}) {
  if (!comps.length) return [];
  const areas = comps.map((c) => c.area).sort((a, b) => a - b);
  const heights = comps.map((c) => c.y1 - c.y0).sort((a, b) => a - b);
  const maxArea = areas[areas.length - 1];
  const medH = heights[Math.floor(heights.length / 2)];
  const minA = minArea != null ? minArea : Math.max(4, maxArea * 0.004);
  let glyphs = comps.filter((c) => c.area >= minA).map((c) => ({ ...c, members: [...c.members] }));
  if (mergeStacked) {
    let changed = true;
    while (changed) {
      changed = false;
      outer: for (let i = 0; i < glyphs.length; i++) for (let j = i + 1; j < glyphs.length; j++) {
        const a = glyphs[i], b = glyphs[j];
        const wa = a.x1 - a.x0, wb = b.x1 - b.x0;
        const xo = ovl(a.x0, a.x1, b.x0, b.x1);
        const yo = ovl(a.y0, a.y1, b.y0, b.y1);
        const gapY = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
        const small = Math.min(a.area, b.area), big = Math.max(a.area, b.area);
        // stacked vertically, mostly overlapping horizontally, and close together
        // (at least one part must be short, like a dot or a bar, so letters on different rows
        // of a sheet are never glued together)
        const shortPart = Math.min(a.y1 - a.y0, b.y1 - b.y0) < medH * 0.45;
        const stacked = shortPart && xo >= 0.6 * Math.min(wa, wb) && yo <= 0.15 * Math.min(a.y1 - a.y0, b.y1 - b.y0) && gapY < medH * 0.5;
        // a small piece fully inside another's horizontal span (accents, dots) even when not stacked
        const contained = shortPart && xo >= 0.9 * Math.min(wa, wb) && small < big * 0.3 && gapY < medH * 0.5;
        // one box (mostly) inside the other: concentric / inline letter styles, rings, frames
        const inter = xo * yo, smallBox = Math.min(wa * (a.y1 - a.y0), wb * (b.y1 - b.y0));
        const nested = smallBox > 0 && inter >= 0.85 * smallBox;
        // a small dot sitting just above a stem (i, j, also in italics where it is shifted)
        const [sm, bg] = a.area < b.area ? [a, b] : [b, a];
        const smW = sm.x1 - sm.x0, smCx = (sm.x0 + sm.x1) / 2;
        const dotAbove = sm.area < bg.area * 0.25 && sm.y1 <= bg.y0 + 2 && (bg.y0 - sm.y1) < medH * 0.45 &&
          smCx >= bg.x0 - 0.6 * smW && smCx <= bg.x1 + 0.6 * smW && (sm.y1 - sm.y0) < medH * 0.45;
        if (stacked || contained || nested || dotAbove) {
          glyphs[i] = mergeTwo(a, b);
          glyphs.splice(j, 1);
          changed = true;
          break outer;
        }
      }
    }
  }
  return orderReading(glyphs);
}

// Is pixel (x, y) inside the glyph's clip rectangle (if it has one)?
export function inClip(g, x, y) {
  if (g.clipX0 != null && (x < g.clipX0 || x >= g.clipX1)) return false;
  if (g.clipY0 != null && (y < g.clipY0 || y >= g.clipY1)) return false;
  return true;
}

export function mergeTwo(a, b) {
  const clip = (a.clipX0 != null || b.clipX0 != null)
    ? { clipX0: Math.min(a.clipX0 ?? -Infinity, b.clipX0 ?? -Infinity), clipX1: Math.max(a.clipX1 ?? Infinity, b.clipX1 ?? Infinity) } : {};
  if (a.clipY0 != null || b.clipY0 != null) {
    clip.clipY0 = Math.min(a.clipY0 ?? -Infinity, b.clipY0 ?? -Infinity); clip.clipY1 = Math.max(a.clipY1 ?? Infinity, b.clipY1 ?? Infinity);
  }
  return {
    ...clip,
    id: Math.min(a.id, b.id),
    x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
    area: a.area + b.area, members: [...new Set([...a.members, ...b.members])], line: a.line,
  };
}

// Sort glyphs into text lines (top to bottom) and left to right. Adds .line index.
// Lines are matched against their "core band" (median top/bottom of members), so tall letters
// and descenders don't make neighbouring rows run together.
export function orderReading(glyphs) {
  if (!glyphs.length) return glyphs;
  const hs = glyphs.map((g) => g.y1 - g.y0).sort((a, b) => a - b);
  const medH = hs[Math.floor(hs.length / 2)];
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  // biggest glyphs first so lines get seeded by normal letters, not by dots or commas
  const sorted = [...glyphs].sort((a, b) => (b.y1 - b.y0) - (a.y1 - a.y0) || (a.y0 - b.y0));
  const lines = [];
  for (const g of sorted) {
    const cy = (g.y0 + g.y1) / 2;
    let best = null, bestD = Infinity;
    for (const L of lines) {
      const o = ovl(g.y0, g.y1, L.b0, L.b1);
      const d = Math.abs(cy - L.cy);
      const need = 0.5 * Math.min(g.y1 - g.y0, L.b1 - L.b0);
      if ((o >= need || d < medH * 0.35) && d < bestD) { best = L; bestD = d; }
    }
    if (!best && (g.y1 - g.y0) < medH * 0.5 && lines.length) {
      // small marks (dots, commas, quotes) join the nearest line instead of starting one
      for (const L of lines) {
        const d = Math.min(Math.abs(g.y1 - L.b0), Math.abs(g.y0 - L.b1), Math.abs(cy - L.cy));
        if (d < medH * 1.0 && d < bestD) { best = L; bestD = d; }
      }
    }
    if (best) {
      best.items.push(g);
      best.b0 = med(best.items.map((it) => it.y0)); best.b1 = med(best.items.map((it) => it.y1));
      best.cy = (best.b0 + best.b1) / 2;
    } else lines.push({ b0: g.y0, b1: g.y1, cy, items: [g] });
  }
  lines.sort((a, b) => a.cy - b.cy);
  const out = [];
  lines.forEach((L, li) => {
    L.items.sort((a, b) => (a.x0 + a.x1) - (b.x0 + b.x1));
    for (const g of L.items) out.push({ ...g, line: li });
  });
  return out;
}

// Extract a glyph's soft-ink crop (only the pixels that belong to its blobs, with a 1px margin
// for antialiasing). Returns Gray {width,height,data} plus origin.
export function glyphCrop(ink, labels, glyph, pad = 1) {
  const W = ink.width, H = ink.height;
  const x0 = Math.max(0, glyph.x0 - pad), y0 = Math.max(0, glyph.y0 - pad);
  const x1 = Math.min(W, glyph.x1 + pad), y1 = Math.min(H, glyph.y1 + pad);
  const w = x1 - x0, h = y1 - y0;
  const data = new Float32Array(w * h);
  const own = new Set(glyph.members);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y0 + y) * W + (x0 + x);
    const ax = x0 + x;
    if (!inClip(glyph, ax, y0 + y)) { data[y * w + x] = 0; continue; }
    let keep = labels[i] >= 0 ? own.has(labels[i]) : false;
    if (!keep && labels[i] < 0) {
      // antialiased edge pixel: keep if a neighbour belongs to this glyph
      for (let dy = -1; dy <= 1 && !keep; dy++) for (let dx = -1; dx <= 1 && !keep; dx++) {
        const xx = x0 + x + dx, yy = y0 + y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const l = labels[yy * W + xx];
        if (l >= 0 && own.has(l) && inClip(glyph, xx, yy)) keep = true;
      }
    }
    data[y * w + x] = keep ? ink.data[i] : 0;
  }
  return { width: w, height: h, data, ox: x0, oy: y0 };
}

// Split a glyph at a vertical cut x (image coordinates). Used for touching letters.
// Returns two glyphs that share blobs but are clipped to each side of the cut.
export function splitGlyphAt(glyph, labels, width, cutX, mask) {
  const own = new Set(glyph.members);
  const cx0 = glyph.clipX0 ?? -Infinity, cx1 = glyph.clipX1 ?? Infinity;
  const yc = glyph.clipY0 != null ? { clipY0: glyph.clipY0, clipY1: glyph.clipY1 } : {};
  const parts = [
    { clipX0: cx0, clipX1: cutX, ...yc }, { clipX0: cutX, clipX1: cx1, ...yc },
  ].map((p) => ({ ...p, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, area: 0 }));
  for (let y = glyph.y0; y < glyph.y1; y++) for (let x = glyph.x0; x < glyph.x1; x++) {
    const i = y * width + x;
    if (!mask[i] || !own.has(labels[i])) continue;
    if (!inClip(glyph, x, y)) continue;
    const t = x < cutX ? parts[0] : parts[1];
    t.area++; t.x0 = Math.min(t.x0, x); t.y0 = Math.min(t.y0, y); t.x1 = Math.max(t.x1, x + 1); t.y1 = Math.max(t.y1, y + 1);
  }
  return parts.filter((p) => p.area > 0).map((p, k) => ({ ...p, id: glyph.id * 2 + k + 100000, members: [...glyph.members], line: glyph.line }));
}
