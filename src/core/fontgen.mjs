// Glyphwave core: build a complete font from a few traced letters plus a template font.
import * as opentypeNS from 'opentype.js';
import { traceGray, contoursToCommands } from './trace.mjs';
import { glyphCommands, flatten, fillPolys, polysBounds, transformCmds } from './pathRaster.mjs';
import { scaleBilinear, signedDistance, makeGray, gaussBlur } from './raster.mjs';
import { glyphMetrics, makeSignature, prepare, shapeDistance } from './signature.mjs';
import { rasterGlyph } from './pathRaster.mjs';
import {
  ASCII_PRINTABLE, BASELINE_CHARS, X_HEIGHT_CHARS, CAP_CHARS, ASCENDERS, DESCENDERS, DERIVE_RULES, charClass, UPPER, LOWER, DIGITS,
} from './charsets.mjs';

const opentype = opentypeNS.default || opentypeNS;
const UPM = 1000;
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// samples: [{ ch, crop: Gray (soft ink, 1 = ink), x0, y0, x1, y1, line }]
// (crop covers the glyph box with crop.ox/crop.oy as its image origin)
export function analyzeSamples(samples) {
  const lines = {};
  for (const s of samples) (lines[s.line ?? 0] ||= []).push(s);
  const baseline = {};
  for (const [li, arr] of Object.entries(lines)) {
    const flat = arr.filter((s) => BASELINE_CHARS.has(s.ch)).map((s) => s.y1);
    const nonDesc = arr.filter((s) => !DESCENDERS.has(s.ch)).map((s) => s.y1);
    baseline[li] = median(flat) ?? median(nonDesc) ?? Math.max(...arr.map((s) => s.y1));
  }
  const top = (set) => median(samples.filter((s) => set.has(s.ch)).map((s) => baseline[s.line ?? 0] - s.y0));
  const capPx = top(CAP_CHARS) ?? top(new Set(DIGITS.split('')));
  const xPx = top(X_HEIGHT_CHARS);
  const ascPx = top(ASCENDERS);
  // spacing: gap between neighbours on a line that are not a word space
  // (letters spread out on a sheet or grid say nothing about spacing: use the template's)
  const spread = samples.some((s) => s.spread);
  const gaps = [];
  const ref = capPx || xPx || median(samples.map((s) => s.y1 - s.y0)) || 10;
  for (const arr of spread ? [] : Object.values(lines)) {
    const sorted = [...arr].sort((a, b) => a.x0 - b.x0);
    for (let i = 1; i < sorted.length; i++) {
      const g = sorted[i].x0 - sorted[i - 1].x1;
      if (g > -ref * 0.2 && g < ref * 0.45) gaps.push(g);
    }
  }
  const wordGaps = [];
  for (const arr of spread ? [] : Object.values(lines)) {
    const sorted = [...arr].sort((a, b) => a.x0 - b.x0);
    for (let i = 1; i < sorted.length; i++) { const g = sorted[i].x0 - sorted[i - 1].x1; if (g >= ref * 0.45 && g < ref * 2) wordGaps.push(g); }
  }
  const strokes = samples.filter((s) => /[A-Za-z0-9]/.test(s.ch)).map((s) => glyphMetrics(s.crop).stroke).filter((v) => v > 0);
  return { baseline, capPx, xPx, ascPx, gapPx: median(gaps), wordGapPx: median(wordGaps), strokePx: median(strokes), refPx: ref };
}

function templateHeights(tf) {
  const os2 = tf.tables.os2 || {};
  const bb = (ch) => { const g = tf.charToGlyph(ch); return g && g.index ? g.getBoundingBox() : null; };
  const cap = os2.sCapHeight || (bb('H') ? bb('H').y2 : tf.unitsPerEm * 0.7);
  const xh = os2.sxHeight || (bb('x') ? bb('x').y2 : tf.unitsPerEm * 0.5);
  return { cap, xh };
}

function strokeOfTemplate(tf, chars, unitsToPx) {
  const vals = [];
  for (const ch of chars) {
    const g = tf.charToGlyph(ch);
    if (!g || !g.index) continue;
    const r = rasterGlyph(g, unitsToPx, 2);
    if (!r) continue;
    const m = glyphMetrics(r);
    if (m.stroke > 0) vals.push(m.stroke / unitsToPx); // back to font units
  }
  return median(vals);
}

// Estimate slant difference (radians, positive = leaning right) between the drawn letters and
// the template, by un-shearing the drawn letters until they best match the template shapes.
export function estimateSlant(samples, tf) {
  const angles = [];
  for (let a = -24; a <= 24; a += 3) angles.push(a);
  const votes = [];
  for (const s of samples.slice(0, 16)) {
    if (!/[A-Za-z0-9]/.test(s.ch)) continue;
    const g = tf.charToGlyph(s.ch);
    if (!g || !g.index) continue;
    const r = rasterGlyph(g, 64 / tf.unitsPerEm, 1);
    if (!r) continue;
    const tp = prepare(makeSignature(r));
    let best = 0, bestD = Infinity;
    for (const a of angles) {
      const sheared = shearGray(s.crop, -Math.tan(a * Math.PI / 180));
      const d = shapeDistance(prepare(makeSignature(sheared)), tp);
      if (d < bestD) { bestD = d; best = a; }
    }
    votes.push(best);
  }
  const m = median(votes);
  return m == null ? 0 : (m * Math.PI) / 180;
}

// Shear a gray image horizontally: x' = x + k * (h - y)  (positive k leans right)
function shearGray(g, k) {
  const extra = Math.ceil(Math.abs(k) * g.height);
  const W = g.width + extra;
  const out = makeGray(W, g.height);
  const off = k < 0 ? extra : 0;
  for (let y = 0; y < g.height; y++) {
    const dx = k * (g.height - y) + off;
    for (let x = 0; x < W; x++) {
      const sx = x - dx, x0 = Math.floor(sx), f = sx - x0;
      const a = x0 >= 0 && x0 < g.width ? g.data[y * g.width + x0] : 0;
      const b = x0 + 1 >= 0 && x0 + 1 < g.width ? g.data[y * g.width + x0 + 1] : 0;
      out.data[y * W + x] = a * (1 - f) + b * f;
    }
  }
  return out;
}

// Grow (+) or shrink (-) an outline by `delta` font units, via a distance field, and re-trace.
function offsetOutline(cmds, delta, pxPerUnit = 0.3) {
  const polys = flatten(cmds.map((c) => ({ ...c })), 0.5);
  if (!polys.length) return cmds;
  const b = polysBounds(polys);
  const pad = Math.ceil(Math.abs(delta) * pxPerUnit) + 3;
  const ox = b.x0 * pxPerUnit - pad, oy = -b.y1 * pxPerUnit - pad; // y flipped to image space
  const W = Math.ceil((b.x1 - b.x0) * pxPerUnit) + 2 * pad, H = Math.ceil((b.y1 - b.y0) * pxPerUnit) + 2 * pad;
  const cov = fillPolys(polys, W, H, { transform: (x, y) => [x * pxPerUnit - ox, -y * pxPerUnit - oy] });
  const field = { width: W, height: H, data: cov };
  const sd = signedDistance(field);
  const d = delta * pxPerUnit;
  const out = makeGray(W, H);
  for (let i = 0; i < sd.length; i++) out.data[i] = clamp(0.5 + (sd[i] + d), 0, 1);
  const contours = traceGray(gaussBlur(out, 0.6), { err: 0.35, minArea: 1 });
  return contoursToCommands(contours, (x, y) => [(x + ox) / pxPerUnit, -(y + oy) / pxPerUnit]);
}

function cmdsBounds(cmds) {
  const polys = flatten(cmds, 1);
  return polys.length ? polysBounds(polys) : null;
}

// Trace a drawn sample into font-unit commands with its left ink edge at x = 0 and baseline at y = 0.
function traceSample(s, baselineY, unitsPerPx) {
  const h = s.crop.height;
  const f = clamp(220 / Math.max(8, h), 1, 5);
  const big = f > 1.01 ? scaleBilinear(s.crop, f) : s.crop;
  const contours = traceGray(gaussBlur(big, 0.35 * f), { err: 0.45 * f, minArea: 3 * f * f });
  const ox = s.crop.ox, oy = s.crop.oy;
  const inkLeft = s.x0;
  return contoursToCommands(contours, (x, y) => [((x / f) + ox - inkLeft) * unitsPerPx, (baselineY - ((y / f) + oy)) * unitsPerPx]);
}

function deriveCmds(cmds, op) {
  const b = cmdsBounds(cmds);
  if (!b) return cmds;
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  let fn, reverse = false;
  if (op === 'flipX') { fn = (x, y) => [2 * cx - x, y]; reverse = true; }
  else if (op === 'flipY') { fn = (x, y) => [x, 2 * cy - y]; reverse = true; }
  else if (op === 'rot180') fn = (x, y) => [2 * cx - x, 2 * cy - y];
  else return cmds;
  const t = transformCmds(cmds, fn);
  return reverse ? reverseContours(t) : t;
}

// Reverse the direction of every contour (mirroring flips direction; this restores it).
export function reverseContours(cmds) {
  const out = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    // cur: [M, segs...]; build list of points/segments then reverse
    const start = cur[0];
    const segs = cur.slice(1);
    let pts = [[start.x, start.y]];
    for (const s of segs) pts.push([s.x, s.y]);
    out.push({ type: 'M', x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] });
    for (let i = segs.length - 1; i >= 0; i--) {
      const s = segs[i], to = pts[i];
      if (s.type === 'C') out.push({ type: 'C', x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1, x: to[0], y: to[1] });
      else if (s.type === 'Q') out.push({ type: 'Q', x1: s.x1, y1: s.y1, x: to[0], y: to[1] });
      else out.push({ type: 'L', x: to[0], y: to[1] });
    }
    out.push({ type: 'Z' });
    cur = [];
  };
  for (const c of cmds) {
    if (c.type === 'M') { flush(); cur = [c]; }
    else if (c.type === 'Z') flush();
    else cur.push(c);
  }
  flush();
  return out;
}

// Split commands into contours.
function splitContours(cmds) {
  const out = []; let cur = null;
  for (const c of cmds) {
    if (c.type === 'M') { if (cur) out.push(cur); cur = [c]; }
    else if (c.type === 'Z') { if (cur) { cur.push(c); out.push(cur); cur = null; } }
    else if (cur) cur.push(c);
  }
  if (cur) out.push(cur);
  return out;
}

function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length / 2 - 1; i < poly.length / 2; j = i++) {
    const xi = poly[2 * i], yi = poly[2 * i + 1], xj = poly[2 * j], yj = poly[2 * j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Make every outer contour clockwise and every hole counter-clockwise (y-up font space),
// which is the TrueType rule. (CFF/OTF wants the opposite; see reverseContours.)
export function orientTrueType(cmds) {
  const contours = splitContours(cmds);
  const polys = contours.map((c) => flatten(c, 2)[0] || []);
  const out = [];
  contours.forEach((c, i) => {
    const p = polys[i];
    if (p.length < 6) return;
    let area = 0;
    for (let a = 0, n = p.length / 2; a < n; a++) { const b = (a + 1) % n; area += p[2 * a] * p[2 * b + 1] - p[2 * b] * p[2 * a + 1]; }
    let depth = 0;
    polys.forEach((q, j) => { if (j !== i && q.length >= 6 && pointInPoly(p[0], p[1], q)) depth++; });
    const isOuter = depth % 2 === 0;
    const clockwise = area < 0; // y-up: negative signed area = clockwise
    const want = isOuter; // outer -> clockwise, hole -> counter-clockwise
    out.push(...(clockwise === want ? c : reverseContours(c)));
  });
  return out;
}

function toPath(cmds) {
  const p = new opentype.Path();
  for (const c of cmds) {
    const r = (v) => Math.round(v * 10) / 10;
    if (c.type === 'M') p.moveTo(r(c.x), r(c.y));
    else if (c.type === 'L') p.lineTo(r(c.x), r(c.y));
    else if (c.type === 'Q') p.quadraticCurveTo(r(c.x1), r(c.y1), r(c.x), r(c.y));
    else if (c.type === 'C') p.curveTo(r(c.x1), r(c.y1), r(c.x2), r(c.y2), r(c.x), r(c.y));
    else if (c.type === 'Z') p.close();
  }
  return p;
}

function glyphName(ch) {
  const names = { ' ': 'space', '!': 'exclam', '"': 'quotedbl', '#': 'numbersign', '$': 'dollar', '%': 'percent', '&': 'ampersand', "'": 'quotesingle', '(': 'parenleft', ')': 'parenright', '*': 'asterisk', '+': 'plus', ',': 'comma', '-': 'hyphen', '.': 'period', '/': 'slash', ':': 'colon', ';': 'semicolon', '<': 'less', '=': 'equal', '>': 'greater', '?': 'question', '@': 'at', '[': 'bracketleft', '\\': 'backslash', ']': 'bracketright', '^': 'asciicircum', '_': 'underscore', '`': 'grave', '{': 'braceleft', '|': 'bar', '}': 'braceright', '~': 'asciitilde', '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine' };
  return names[ch] || (/[A-Za-z]/.test(ch) ? ch : 'uni' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
}

// Main entry.
// samples: drawn/detected letters with labels; template: opentype Font to borrow from.
// options: { familyName, styleName, matchWeight, matchSlant, borrowOwn, chars }
// Returns { font (opentype.Font), report: { [ch]: 'yours'|'derived'|'template' }, info }
export function generateFont(samples, template, options = {}) {
  const {
    familyName = 'Glyphwave Custom', styleName = 'Regular', matchWeight = true, matchSlant = true, borrowOwn = true,
    chars = ASCII_PRINTABLE, onProgress = null,
  } = options;
  const good = samples.filter((s) => s.ch && [...s.ch].length === 1);
  const first = {};
  for (const s of good) if (!first[s.ch]) first[s.ch] = s;
  const A = analyzeSamples(good);
  const k = UPM / template.unitsPerEm;
  const th = templateHeights(template);
  // units per image pixel
  let s;
  if (A.capPx) s = (th.cap * k) / A.capPx;
  else if (A.xPx) s = (th.xh * k) / A.xPx;
  else {
    const ratios = good.map((g) => { const tg = template.charToGlyph(g.ch); if (!tg || !tg.index) return null; const bb = tg.getBoundingBox(); return ((bb.y2 - bb.y1) * k) / (g.y1 - g.y0); }).filter(Boolean);
    s = median(ratios) || UPM * 0.7 / Math.max(...good.map((g) => g.y1 - g.y0), 1);
  }
  // lowercase vertical scale so template lowercase matches the drawn x-height
  const vLower = A.xPx ? clamp((A.xPx * s) / (th.xh * k), 0.6, 1.6) : 1;
  const vClass = (ch) => (LOWER.includes(ch) ? vLower : 1);
  // horizontal scale per class from drawn vs template widths
  const hr = { upper: [], lower: [], digit: [], other: [] };
  for (const g of Object.values(first)) {
    const tg = template.charToGlyph(g.ch);
    if (!tg || !tg.index) continue;
    const bb = tg.getBoundingBox();
    const tw = (bb.x2 - bb.x1) * k * vClass(g.ch);
    if (tw > 20) hr[charClass(g.ch)].push(((g.x1 - g.x0) * s) / tw);
  }
  const allH = [...hr.upper, ...hr.lower, ...hr.digit, ...hr.other];
  const hAll = clamp(median(allH) ?? 1, 0.5, 2);
  const hClass = (ch) => clamp(median(hr[charClass(ch)]) ?? hAll, 0.5, 2);
  // weight
  let delta = 0;
  if (matchWeight && A.strokePx) {
    const sampleChars = Object.keys(first).filter((c) => /[A-Za-z0-9]/.test(c)).join('') || 'Hno';
    const tStroke = strokeOfTemplate(template, sampleChars, 80 / template.unitsPerEm);
    if (tStroke) {
      const userUnits = A.strokePx * s;
      const tUnits = tStroke * k * (hAll + 1) / 2;
      delta = clamp((userUnits - tUnits) / 2, -0.2 * tUnits, 0.6 * tUnits);
      delta = clamp(delta, -60, 90);
      if (Math.abs(delta) < 4) delta = 0;
    }
  }
  const slant = matchSlant && good.length ? estimateSlant(good, template) : 0;
  const shear = Math.abs(slant) > (2 * Math.PI / 180) ? Math.tan(slant) : 0;
  // spacing
  const userSB = A.gapPx != null ? Math.max(0, A.gapPx * s / 2) : null;
  let tSB = [];
  for (const ch of 'HOnoadp') {
    const tg = template.charToGlyph(ch);
    if (!tg || !tg.index) continue;
    const bb = tg.getBoundingBox();
    tSB.push(((bb.x1) + (tg.advanceWidth - bb.x2)) / 2 * k * hAll);
  }
  const tSBavg = median(tSB) || 50;
  const sbRatio = userSB != null ? clamp(userSB / tSBavg, 0.3, 3) : 1;

  const glyphs = [new opentype.Glyph({ name: '.notdef', unicode: undefined, advanceWidth: 500, path: notdefPath() })];
  const report = {};
  const spaceT = template.charToGlyph(' ');
  const spaceAdv = A.wordGapPx != null ? A.wordGapPx * s : (spaceT && spaceT.advanceWidth ? spaceT.advanceWidth * k * hAll : 250);
  glyphs.push(new opentype.Glyph({ name: 'space', unicode: 32, advanceWidth: Math.round(spaceAdv), path: new opentype.Path() }));
  const list = [...new Set([...chars])].filter((c) => c !== ' ');
  let i = 0;
  let yMax = 0, yMin = 0;
  const ttCmds = [];
  for (const ch of list) {
    if (onProgress) onProgress(i++ / list.length, ch);
    let cmds = null, source = null, lsb = 0, rsb = 0;
    if (first[ch]) {
      const smp = first[ch];
      cmds = traceSample(smp, A.baseline[smp.line ?? 0], s);
      source = 'yours';
    } else if (borrowOwn) {
      const rule = DERIVE_RULES.find((r) => r.to === ch && first[r.from]);
      if (rule) {
        const smp = first[rule.from];
        cmds = deriveCmds(traceSample(smp, A.baseline[smp.line ?? 0], s), rule.op);
        const b = cmdsBounds(cmds);
        if (b && rule.op !== 'flipX') {
          // keep the derived letter sitting on the baseline the way the target usually does
          const tg = template.charToGlyph(ch);
          if (tg && tg.index) { const bb = tg.getBoundingBox(); const want = bb.y1 * k * vClass(ch); cmds = transformCmds(cmds, (x, y) => [x, y - b.y0 + want]); }
        }
        source = 'derived';
      }
    }
    const tg = template.charToGlyph(ch);
    if (!cmds) {
      if (!tg || !tg.index) continue;
      const v = vClass(ch), h = hClass(ch);
      cmds = transformCmds(glyphCommands(tg), (x, y) => [x * k * h + (shear ? shear * y * k * v : 0), y * k * v]);
      if (delta) { const o = offsetOutline(cmds, delta); if (cmdsBounds(o)) cmds = o; }
      source = 'template';
    }
    const b = cmdsBounds(cmds);
    if (!b) continue;
    // sidebearings
    if (tg && tg.index) {
      const bb = tg.getBoundingBox();
      const h = hClass(ch);
      lsb = Math.max(0, bb.x1 * k * h) * sbRatio;
      rsb = Math.max(0, (tg.advanceWidth - bb.x2) * k * h) * sbRatio;
      if (source === 'template' && delta < 0) { lsb -= delta; rsb -= delta; }
    } else { lsb = rsb = userSB ?? tSBavg; }
    if (source === 'yours' && userSB != null) { lsb = rsb = userSB; }
    const dx = lsb - b.x0;
    cmds = transformCmds(cmds, (x, y) => [x + dx, y]);
    const adv = Math.round((b.x1 - b.x0) + lsb + rsb);
    yMax = Math.max(yMax, b.y1); yMin = Math.min(yMin, b.y0);
    cmds = orientTrueType(cmds);
    glyphs.push(new opentype.Glyph({ name: glyphName(ch), unicode: ch.charCodeAt(0), advanceWidth: Math.max(1, adv), path: toPath(reverseContours(cmds)) }));
    ttCmds.push(cmds);
    report[ch] = source;
  }
  const asc = Math.round(Math.max(template.ascender * k, yMax));
  const desc = Math.round(Math.min(template.descender * k, yMin));
  const meta = {
    familyName, styleName, unitsPerEm: UPM, ascender: asc, descender: desc,
    designer: 'Made with Glyphwave', manufacturer: 'Glyphwave',
    description: `Generated by Glyphwave. Missing letters adapted from ${template.names?.fontFamily?.en || 'a template font'}.`,
  };
  // CFF (.otf) wants counter-clockwise outers; the TrueType twin keeps clockwise outers and is
  // only used as the source for .ttf conversion.
  const font = new opentype.Font({ ...meta, glyphs });
  const ttGlyphs = glyphs.map((g, idx) => idx < 2 ? g : new opentype.Glyph({ name: g.name, unicode: g.unicode, advanceWidth: g.advanceWidth, path: toPath(ttCmds[idx - 2]) }));
  const fontTT = new opentype.Font({ ...meta, glyphs: ttGlyphs });
  return {
    font, fontTT, report,
    info: { unitsPerPx: s, vLower, hAll, weightDelta: delta, slantDeg: slant * 180 / Math.PI, sidebearing: userSB, templateFamily: template.names?.fontFamily?.en, analysis: A },
  };
}

function notdefPath() {
  const p = new opentype.Path();
  p.moveTo(50, 0); p.lineTo(450, 0); p.lineTo(450, 700); p.lineTo(50, 700); p.close();
  p.moveTo(100, 50); p.lineTo(100, 650); p.lineTo(400, 650); p.lineTo(400, 50); p.close();
  return p;
}

export function fontToOTF(font) { return font.toArrayBuffer(); }
