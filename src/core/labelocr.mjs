// Glyphwave core: read the small printed labels on a character-map sheet (the letter name in one
// corner, often the character code in the other) so each drawn glyph can be named automatically.
// This is a tiny offline OCR for single printed characters: each label character is compared with
// shape templates of the printable ASCII set taken from several common UI fonts
// (ocr-templates.json, made by tools/make-ocr-templates.mjs).
import { connectedComponents } from './components.mjs';
import { cellAt } from './grid.mjs';

export const OCR = 16; // template grid size
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ---- shared bits (also used by the template maker) ----

// Area-average / bilinear resize of a float image region into an OCR x OCR grid, keeping aspect.
export function ocrSignature(gray, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (gray[y * w + x] > 0.2) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  x1++; y1++;
  const bw = x1 - x0, bh = y1 - y0, side = Math.max(bw, bh);
  const sx = x0 - (side - bw) / 2, sy = y0 - (side - bh) / 2;
  const out = new Float32Array(OCR * OCR);
  const step = side / OCR;
  // supersample each cell 4x4 with bilinear taps: works for both shrinking and enlarging
  for (let gy = 0; gy < OCR; gy++) for (let gx = 0; gx < OCR; gx++) {
    let s = 0;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const u = sx + (gx + (i + 0.5) / 4) * step - 0.5, v = sy + (gy + (j + 0.5) / 4) * step - 0.5;
      s += bil(gray, w, h, u, v);
    }
    out[gy * OCR + gx] = s / 16;
  }
  return { sig: blurSig(normalize(out)), bw, bh, x0, y0, x1, y1 };
}

function bil(g, w, h, u, v) {
  const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? 0 : g[y * w + x];
  return at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy) + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy;
}

function normalize(a) {
  let m = 0; for (const v of a) m = Math.max(m, v);
  if (m > 0) for (let i = 0; i < a.length; i++) a[i] = Math.min(1, a[i] / m);
  return a;
}

// light blur so a 1px-thin printed stroke and a bolder template still line up
function blurSig(a) {
  const k = [0.25, 0.5, 0.25], t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < OCR; y++) for (let x = 0; x < OCR; x++) { let s = 0; for (let d = -1; d <= 1; d++) { const xx = x + d; if (xx >= 0 && xx < OCR) s += a[y * OCR + xx] * k[d + 1]; } t[y * OCR + x] = s; }
  for (let y = 0; y < OCR; y++) for (let x = 0; x < OCR; x++) { let s = 0; for (let d = -1; d <= 1; d++) { const yy = y + d; if (yy >= 0 && yy < OCR) s += t[yy * OCR + x] * k[d + 1]; } o[y * OCR + x] = s; }
  // zero-mean, unit-length so the comparison is a correlation
  let mean = 0; for (const v of o) mean += v; mean /= o.length;
  let n = 0; for (let i = 0; i < o.length; i++) { o[i] -= mean; n += o[i] * o[i]; }
  n = Math.sqrt(n) || 1; for (let i = 0; i < o.length; i++) o[i] /= n;
  return o;
}

export function decodeTemplates(json) {
  const out = [];
  for (const t of json.templates) {
    const bytes = typeof Buffer !== 'undefined' ? Buffer.from(t.s, 'base64') : Uint8Array.from(atob(t.s), (c) => c.charCodeAt(0));
    const sig = new Float32Array(OCR * OCR);
    for (let i = 0; i < sig.length; i++) sig[i] = (bytes[i] - 128) / 127 * json.scale;
    out.push({ ch: t.c, sig, aspect: t.a, hRel: t.h, bottom: t.b, font: t.f });
  }
  return out;
}

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// Score every template against one character image. ref = { cap, baseline } in pixels of the label
// (optional): lets small and capital letters of the same shape be told apart.
export function recogniseChar(item, templates, ref = null, allowed = null) {
  const best = new Map();
  const aspect = item.bw / Math.max(1, item.bh);
  for (const t of templates) {
    if (allowed && !allowed.has(t.ch)) continue;
    let cost = 1 - dot(item.sig, t.sig); // 0 = identical shape
    cost += 0.35 * Math.abs(Math.log((aspect + 0.08) / (t.aspect + 0.08)));
    if (ref && ref.cap > 0) {
      const hRel = item.bh / ref.cap, bottom = (ref.baseline - item.y1) / ref.cap;
      cost += 0.9 * Math.abs(hRel - t.hRel) + 0.9 * Math.abs(bottom - t.bottom);
    }
    const prev = best.get(t.ch);
    if (prev == null || cost < prev) best.set(t.ch, cost);
  }
  return [...best.entries()].map(([ch, cost]) => ({ ch, cost })).sort((a, b) => a.cost - b.cost);
}

// ---- reading a sheet ----

// Pixels that are faint printed marks (labels): clearly different from the cell's paper, not a
// grid line, and not part of (or touching) the drawn letter.
export function findLabelInk(grid, lum, glyphMask, darkText = true, extra = null) {
  const W = grid.width, H = grid.height;
  const out = new Uint8Array(W * H);
  const near = new Uint8Array(W * H); // letter pixels grown by 2px
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!glyphMask[y * W + x]) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) near[yy * W + xx] = 1; }
  }
  for (const c of grid.cells) {
    const vals = [];
    for (let y = c.y0; y < c.y1; y += 2) for (let x = c.x0; x < c.x1; x += 2) vals.push(lum.data[y * W + x]);
    vals.sort((a, b) => a - b);
    const paper = darkText ? vals[Math.floor(vals.length * 0.7)] : vals[Math.floor(vals.length * 0.3)];
    for (let y = c.y0; y < c.y1; y++) for (let x = c.x0; x < c.x1; x++) {
      const i = y * W + x;
      if (grid.lineMask[i] || near[i]) continue;
      if (extra && extra[i]) { out[i] = 1; continue; }
      const d = darkText ? paper - lum.data[i] : lum.data[i] - paper;
      if (d > 0.1) out[i] = 1;
    }
  }
  return out;
}

// Split one label (a few light shapes) into characters: shapes that overlap in x belong together
// (the dot of an i, the two bars of =, the parts of %).
function splitChars(parts) {
  const sorted = [...parts].sort((a, b) => a.x0 - b.x0);
  const chars = [];
  for (const p of sorted) {
    const last = chars[chars.length - 1];
    const overlap = last ? Math.min(last.x1, p.x1) - Math.max(last.x0, p.x0) : -1;
    if (last && overlap >= -0.5 && overlap >= 0.3 * Math.min(p.x1 - p.x0, last.x1 - last.x0) - 0.5) {
      last.x0 = Math.min(last.x0, p.x0); last.x1 = Math.max(last.x1, p.x1); last.y0 = Math.min(last.y0, p.y0); last.y1 = Math.max(last.y1, p.y1); last.parts.push(p);
    } else chars.push({ x0: p.x0, x1: p.x1, y0: p.y0, y1: p.y1, parts: [p] });
  }
  return chars;
}

// Soft ink image of a small box: 0 = paper, 1 = darkest ink inside the box.
export function inkBox(lum, W, box, pad = 2) {
  const x0 = Math.max(0, box.x0 - pad), y0 = Math.max(0, box.y0 - pad);
  const x1 = Math.min(W, box.x1 + pad), y1 = Math.min(lum.height, box.y1 + pad);
  const w = x1 - x0, h = y1 - y0;
  const vals = new Float32Array(w * h);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) vals[(y - y0) * w + (x - x0)] = lum.data[y * W + x];
  const sorted = [...vals].sort((a, b) => a - b);
  const lo = sorted[0], hi = sorted[sorted.length - 1], mid = sorted[Math.floor(sorted.length * 0.5)];
  const darkInk = (mid - lo) > (hi - mid); // paper is the majority
  const bg = darkInk ? sorted[Math.floor(sorted.length * 0.9)] : sorted[Math.floor(sorted.length * 0.1)];
  const ink = darkInk ? lo : hi;
  const span = Math.abs(bg - ink) || 1;
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = Math.max(0, Math.min(1, (Math.abs(bg - vals[i]) * (darkInk ? (vals[i] < bg ? 1 : 0) : (vals[i] > bg ? 1 : 0))) / span * 1.2 - 0.1));
  return { g, w, h, ox: x0, oy: y0 };
}

// Split a label image into characters using the ink in each column. With `force`, make exactly
// that many pieces: split the widest piece at its emptiest column, or join across the smallest gap.
export function segmentColumns(b, force = 0) {
  const prof = new Float32Array(b.w);
  let peak = 0;
  for (let x = 0; x < b.w; x++) { let s = 0; for (let y = 0; y < b.h; y++) s += b.g[y * b.w + x]; prof[x] = s; peak = Math.max(peak, s); }
  // natural pieces: separate blobs of ink (in 2D, so slightly overlapping columns still split),
  // with blobs that share most of their columns joined (the parts of = % i :)
  const bin = new Uint8Array(b.w * b.h);
  for (let i = 0; i < bin.length; i++) bin[i] = b.g[i] > 0.4 ? 1 : 0;
  const { comps } = connectedComponents(bin, b.w, b.h);
  let segs = comps.filter((c) => c.area >= 2).map((c) => [c.x0, c.x1]).sort((p, q) => p[0] - q[0]);
  for (let i = 0; i + 1 < segs.length;) {
    const [a0, e0] = segs[i], [a1, e1] = segs[i + 1];
    const ov = Math.min(e0, e1) - Math.max(a0, a1);
    if (ov >= 0.5 * Math.min(e0 - a0, e1 - a1) || e1 <= e0) segs.splice(i, 2, [Math.min(a0, a1), Math.max(e0, e1)]); else i++;
  }
  let ty = b.h, by = -1;
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) if (b.g[y * b.w + x] > 0.25) { if (y < ty) ty = y; if (y > by) by = y; }
  const hh = Math.max(1, by - ty + 1);
  const splitWidest = (parts = 2) => {
    let wi = 0; segs.forEach((sg, i) => { if (sg[1] - sg[0] > segs[wi][1] - segs[wi][0]) wi = i; });
    const [a0, e0] = segs[wi]; const wd = e0 - a0; if (wd < 2) return false;
    // cut near where an even split would put it, at the emptiest column close by
    const c = a0 + wd / parts;
    let best = Math.round(c), bv = Infinity;
    for (let x = Math.round(c - wd * 0.15); x <= Math.round(c + wd * 0.15); x++) if (x > a0 && x < e0 && prof[x] < bv) { bv = prof[x]; best = x; }
    segs.splice(wi, 1, [a0, best], [best, e0]); return true;
  };
  if (force) {
    while (segs.length > force) { let gi = 0, gv = Infinity; for (let i = 0; i + 1 < segs.length; i++) { const g = segs[i + 1][0] - segs[i][1]; if (g < gv) { gv = g; gi = i; } } segs.splice(gi, 2, [segs[gi][0], segs[gi + 1][1]]); }
    while (segs.length && segs.length < force) if (!splitWidest(force - segs.length + 1)) break;
  } else {
    // pieces much wider than one character are touching characters
    for (let guard = 0; guard < 8; guard++) { const wide = segs.some((sg) => sg[1] - sg[0] > hh * 0.95); if (!wide || !splitWidest()) break; }
  }
  return segs.map(([a0, e0]) => {
    const w = e0 - a0, g = new Float32Array(w * b.h);
    for (let y = 0; y < b.h; y++) for (let x = 0; x < w; x++) g[y * w + x] = b.g[y * b.w + a0 + x];
    const sg = ocrSignature(g, w, b.h);
    return sg ? { ...sg, y0: sg.y0 + b.oy, y1: sg.y1 + b.oy } : null;
  }).filter(Boolean);
}

// Find the label shapes of every cell, group them into labels and read them.
// grid: from findGrid. lum: luminance Gray (0 dark .. 1 light, or the reverse polarity).
// labelMask: Uint8Array of pixels that are label ink (not grid lines, not the drawn letters).
// Returns Map(cellKey "row,col" -> { ch, conf, code, text }).
export function readGridLabels(grid, lum, labelMask, templates) {
  const W = grid.width, H = grid.height;
  const { comps } = connectedComponents(labelMask, W, H);
  const byCell = new Map();
  for (const c of comps) {
    if (c.area < 2) continue;
    const cell = cellAt(grid, (c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2);
    if (!cell) continue;
    const k = cell.row + ',' + cell.col;
    if (!byCell.has(k)) byCell.set(k, { cell, parts: [] });
    byCell.get(k).parts.push(c);
  }
  // group each cell's label shapes into separate labels (left corner name / right corner code)
  const groups = [];
  for (const [k, { cell, parts }] of byCell) {
    const cw = cell.x1 - cell.x0;
    const chars = splitChars(parts);
    const labs = [];
    for (const c of chars) {
      const last = labs[labs.length - 1];
      if (last && c.x0 - last.x1 < Math.max(3, cw * 0.12) && Math.abs((c.y0 + c.y1) / 2 - (last.y0 + last.y1) / 2) < Math.max(4, (c.y1 - c.y0))) { last.chars.push(c); last.x1 = Math.max(last.x1, c.x1); last.y0 = Math.min(last.y0, c.y0); last.y1 = Math.max(last.y1, c.y1); }
      else labs.push({ x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, chars: [c] });
    }
    groups.push({ key: k, cell, labs });
  }
  const DIGITS = new Set('0123456789'.split(''));
  const digitT = templates.filter((t) => DIGITS.has(t.ch));
  for (const G of groups) for (const lab of G.labs) { lab.ink = inkBox(lum, W, lab, 1); lab.items = segmentColumns(lab.ink); lab.byX = lab.x0; }
  const readDigits = (lab) => {
    if (lab.items.length < 2 || lab.items.length > 6) return null;
    const reads = lab.items.map((it) => recogniseChar(it, digitT));
    const v = parseInt(reads.map((rr) => rr[0].ch).join(''), 10);
    const cost = Math.max(...reads.map((rr) => rr[0].cost));
    return { reads, v, cost, ok: v >= 32 && v <= 0x2ffff && v !== 127 && cost < 0.6 };
  };
  // What kind of sheet is it? Two labels per cell = name + number; one label per cell = names,
  // unless nearly all of them read cleanly as numbers.
  const two = groups.filter((G) => G.labs.length >= 2).length;
  const singles = groups.filter((G) => G.labs.length === 1);
  const numericSingles = singles.filter((G) => { const d = readDigits(G.labs[0]); return d && d.ok; }).length;
  const kind = two >= groups.length * 0.5 ? 'both' : (singles.length && numericSingles >= singles.length * 0.8 ? 'codes' : 'names');
  const per = [];
  for (const G of groups) {
    const byX = [...G.labs].sort((a, b) => a.x0 - b.x0);
    let nameLab = null, codeLab = null;
    if (kind === 'both') { if (byX.length >= 2) { nameLab = byX[0]; codeLab = byX[byX.length - 1]; } else { const d = readDigits(byX[0]); if (d && d.ok) codeLab = byX[0]; else nameLab = byX[0]; } }
    else if (kind === 'codes') codeLab = byX[byX.length - 1];
    else nameLab = byX.find((l) => (l.x1 - l.x0) <= 1.8 * Math.max(1, l.y1 - l.y0) + 2) || byX[0];
    per.push({ G, nameLab, codeLab });
  }
  // size references for telling small letters from capitals
  const capFromCodes = median(per.filter((p) => p.codeLab).map((p) => p.codeLab.y1 - p.codeLab.y0));
  const nameHeights = per.filter((p) => p.nameLab).map((p) => p.nameLab.y1 - p.nameLab.y0).sort((a, b) => a - b);
  const capFromNames = nameHeights.length ? nameHeights[Math.floor(nameHeights.length * 0.6)] : null;
  // where the baseline sits in a cell: the usual distance from the label bottom to the cell bottom
  const baseOff = median(per.filter((p) => p.nameLab).map((p) => p.G.cell.y1 - p.nameLab.y1));
  const out = new Map();
  for (const { G, nameLab, codeLab } of per) {
    let nameReads = null;
    if (nameLab) {
      const b = inkBox(lum, W, nameLab);
      const sg = ocrSignature(b.g, b.w, b.h);
      if (sg) {
        const item = { ...sg, y0: sg.y0 + b.oy, y1: sg.y1 + b.oy };
        const ref = codeLab ? { cap: codeLab.y1 - codeLab.y0, baseline: codeLab.y1 }
          : (capFromCodes || capFromNames) ? { cap: capFromCodes || capFromNames, baseline: baseOff != null ? G.cell.y1 - baseOff : nameLab.y1 } : null;
        nameReads = recogniseChar(item, templates, ref);
      }
    }
    const cache = new Map();
    const codeCost = (str) => {
      if (!codeLab) return null;
      if (cache.has(str)) return cache.get(str);
      const items = segmentColumns(codeLab.ink, str.length);
      let c = Infinity;
      if (items.length === str.length) {
        c = 0;
        for (let i = 0; i < str.length; i++) {
          const rr = recogniseChar(items[i], digitT);
          const mine = rr.find((x) => x.ch === str[i]);
          c += mine ? (mine.cost - rr[0].cost) + mine.cost * 0.25 : 2;
        }
        c /= str.length;
      }
      cache.set(str, c); return c;
    };
    // candidate characters: the best name readings, and the numbers the digits could be
    const cands = new Map();
    if (nameReads) for (const x of nameReads.slice(0, 12)) cands.set(x.ch, x.cost - nameReads[0].cost);
    const d = codeLab ? readDigits(codeLab) : null;
    if (d && d.reads.length <= 4) {
      let combos = [''];
      for (const rr of d.reads) combos = combos.flatMap((p) => rr.slice(0, 2).map((x) => p + x.ch));
      for (const cs of combos) {
        const v = parseInt(cs, 10); if (!(v >= 32 && v <= 0x2ffff) || v === 127) continue;
        const c = String.fromCodePoint(v);
        if (/[\p{M}\p{C}\p{Z}]/u.test(c)) continue; // marks, controls and spaces aren't drawn letters
        // outside Basic Latin / Latin-1 a number reading has to be clearly better to win
        const far = v > 255 ? 0.25 : 0;
        if (!cands.has(c)) { const nr = nameReads && nameReads.find((x) => x.ch === c); cands.set(c, (nr ? nr.cost - nameReads[0].cost : (nameReads ? 0.5 : 0)) + far); }
      }
    }
    if (!cands.size) continue;
    const scored = [...cands].map(([ch, nCost]) => ({ ch, nCost, cCost: codeLab ? codeCost(String(ch.codePointAt(0))) : 0 }));
    const minC = codeLab ? Math.min(...scored.map((x) => x.cCost)) : 0;
    const cW = codeLab ? 2 * Math.max(0.3, Math.min(1, (0.4 - minC) / 0.25)) : 0;
    for (const x of scored) x.total = (nameReads ? 0.5 * x.nCost : 0) + cW * x.cCost;
    scored.sort((a, b) => a.total - b.total);
    const best = scored[0], second = scored[1];
    const margin = second ? second.total - best.total : 1;
    // a name read alone scores on half the scale, so its bar is lower
    const hi = codeLab ? 0.12 : 0.045, mid = codeLab ? 0.05 : 0.02;
    const conf = margin > hi ? 1 : margin > mid ? 0.7 : 0.4;
    out.set(G.key, { ch: best.ch, conf, margin: +margin.toFixed(3), how: codeLab && nameReads ? 'name+code' : codeLab ? 'code' : 'name', code: codeLab ? best.ch.codePointAt(0) : null, cost: +best.total.toFixed(3),
      dbg: globalThis.GW_OCR_DEBUG ? { kind, labs: G.labs.map((l) => [l.x0, l.y0, l.x1, l.y1, l.items.length]), top: scored.slice(0, globalThis.GW_OCR_ALL ? 40 : 4).map((x) => [x.ch, +x.nCost.toFixed(3), +x.cCost.toFixed(3)]) } : undefined });
  }
  return out;
}

// Mask of the pixels that belong to the kept letters (not labels, not specks).
export function letterMask(labels, glyphs, n) {
  const keep = new Set(); for (const g of glyphs) for (const id of g.members || []) keep.add(id);
  const m = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (labels[i] >= 0 && keep.has(labels[i])) m[i] = 1;
  return m;
}

// Give each grid glyph the character its cell's label says. Returns how many were named.
export function nameGlyphsFromLabels(grid, glyphs, read) {
  let n = 0;
  for (const g of glyphs) {
    const cell = g.cell ? cellAt(grid, (g.cell.x0 + g.cell.x1) / 2, (g.cell.y0 + g.cell.y1) / 2) : cellAt(grid, (g.x0 + g.x1) / 2, (g.y0 + g.y1) / 2);
    const r = cell && read.get(cell.row + ',' + cell.col);
    if (r) { g.ch = r.ch; g.labelConf = r.conf; g.fromLabel = true; n++; }
  }
  return n;
}

// One call for the app: read the labels of a detected grid sheet and name its glyphs.
// det needs { grid, lum, labels, glyphs, darkText, labelMask }. Only glyphs with no name yet are named.
// Returns { named, total, unsure }.
export function readSheetLabels(det, templates) {
  const { grid, lum, labels, glyphs } = det;
  if (!grid || !lum || !glyphs || !glyphs.length) return { named: 0, total: glyphs ? glyphs.length : 0, unsure: 0 };
  const lm = findLabelInk(grid, lum, letterMask(labels, glyphs, lum.data.length), det.darkText !== false, det.labelMask || null);
  const read = readGridLabels(grid, lum, lm, templates);
  const todo = glyphs.filter((g) => !g.ch);
  nameGlyphsFromLabels(grid, todo, read);
  let named = 0, unsure = 0;
  for (const g of todo) if (g.fromLabel) { named++; if (g.labelConf < 1) unsure++; }
  return { named, total: glyphs.length, unsure, labels: read.size };
}

// Templates ship next to this file; the app loads them once, on first use.
let tplPromise = null;
export function loadTemplates() {
  if (!tplPromise) tplPromise = fetch(new URL('./ocr-templates.json', import.meta.url)).then((r) => r.json()).then(decodeTemplates).catch((e) => { tplPromise = null; throw e; });
  return tplPromise;
}
