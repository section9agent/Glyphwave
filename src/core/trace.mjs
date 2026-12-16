// Glyphwave core: turn a soft ink image into smooth vector outlines.
// 1) marching squares on the grayscale field (sub-pixel accurate contours)
// 2) corner detection
// 3) least-squares cubic Bezier fitting between corners (Schneider's method)
// Output contours are in image pixel coordinates (y down) and are oriented so that, after
// flipping y for font space, outer contours run counter-clockwise (PostScript/CFF rule).

export function marchingSquares(gray, iso = 0.5) {
  const { width: w, height: h, data } = gray;
  // pad with a 1px border of zeros so every contour closes
  const W = w + 2, H = h + 2;
  const v = (x, y) => (x <= 0 || y <= 0 || x > w || y > h) ? 0 : data[(y - 1) * w + (x - 1)];
  const segs = new Map(); // startKey -> { endKey, p0, p1 }
  const keyH = (x, y) => `h${x},${y}`; // edge from (x,y) to (x+1,y)
  const keyV = (x, y) => `v${x},${y}`; // edge from (x,y) to (x,y+1)
  const ptH = (x, y) => { const a = v(x, y), b = v(x + 1, y); const t = (iso - a) / (b - a); return [x + t - 0.5, y - 0.5]; };
  const ptV = (x, y) => { const a = v(x, y), b = v(x, y + 1); const t = (iso - a) / (b - a); return [x - 0.5, y + t - 0.5]; };
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const tl = v(x, y) >= iso, tr = v(x + 1, y) >= iso, br = v(x + 1, y + 1) >= iso, bl = v(x, y + 1) >= iso;
    if (tl === tr && tr === br && br === bl) continue;
    // crossings in clockwise order: top, right, bottom, left
    const cr = [];
    if (tl !== tr) cr.push({ k: keyH(x, y), p: ptH(x, y), start: tl }); // in->out going clockwise = start
    if (tr !== br) cr.push({ k: keyV(x + 1, y), p: ptV(x + 1, y), start: tr });
    if (br !== bl) cr.push({ k: keyH(x, y + 1), p: ptH(x, y + 1), start: br });
    if (bl !== tl) cr.push({ k: keyV(x, y), p: ptV(x, y), start: bl });
    const n = cr.length;
    const centerIn = (v(x, y) + v(x + 1, y) + v(x + 1, y + 1) + v(x, y + 1)) / 4 >= iso;
    for (let i = 0; i < n; i++) {
      if (!cr[i].start) continue;
      let j;
      if (n === 2) j = (i + 1) % 2;
      else j = centerIn ? (i + 1) % n : (i + n - 1) % n;
      segs.set(cr[i].k + '|' + x + ',' + y, { from: cr[i].k, to: cr[j].k, p0: cr[i].p, p1: cr[j].p });
    }
  }
  // link: index segments by their "from" edge key; a key can be shared by two cells, but the
  // segment that *starts* at an edge is unique per orientation.
  const byFrom = new Map();
  for (const s of segs.values()) byFrom.set(s.from, s);
  const used = new Set();
  const loops = [];
  for (const s0 of byFrom.values()) {
    if (used.has(s0)) continue;
    const pts = [];
    let s = s0, guard = 0;
    while (s && !used.has(s) && guard++ < 1e6) {
      used.add(s);
      pts.push(s.p0[0], s.p0[1]);
      s = byFrom.get(s.to);
    }
    if (pts.length >= 6) loops.push(pts);
  }
  return loops;
}

export function signedArea(pts) {
  let a = 0;
  const n = pts.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += pts[2 * i] * pts[2 * j + 1] - pts[2 * j] * pts[2 * i + 1];
  }
  return a / 2;
}

// Remove nearly duplicate points.
function dedupe(pts, eps = 0.05) {
  const out = [];
  for (let i = 0; i < pts.length; i += 2) {
    const n = out.length;
    if (n && Math.abs(out[n - 2] - pts[i]) < eps && Math.abs(out[n - 1] - pts[i + 1]) < eps) continue;
    out.push(pts[i], pts[i + 1]);
  }
  return out;
}

// Light smoothing of a closed polyline (removes marching-squares jitter, keeps shape).
function smoothClosed(P, iterations = 1) {
  let p = P;
  for (let it = 0; it < iterations; it++) {
    const n = p.length, q = new Array(n);
    for (let i = 0; i < n; i++) {
      const a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n];
      q[i] = [(a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4];
    }
    p = q;
  }
  return p;
}

// Indices of corner points: sharp turns measured over a window of arc length.
function findCorners(P, win, angleDeg) {
  const n = P.length;
  if (n < 8) return [];
  const cum = [0];
  for (let i = 1; i <= n; i++) cum.push(cum[i - 1] + dist(P[i - 1], P[i % n]));
  const total = cum[n];
  const at = (i) => P[((i % n) + n) % n];
  const turn = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // walk back and forward by `win` arc length
    let a = i, la = 0;
    while (la < win && a > i - n + 1) { la += dist(at(a), at(a - 1)); a--; }
    let b = i, lb = 0;
    while (lb < win && b < i + n - 1) { lb += dist(at(b), at(b + 1)); b++; }
    const p = at(i), pa = at(a), pb = at(b);
    const v1 = [p[0] - pa[0], p[1] - pa[1]], v2 = [pb[0] - p[0], pb[1] - p[1]];
    const c = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9);
    turn[i] = Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
  }
  const corners = [];
  const r = Math.max(2, Math.round((win / Math.max(1e-6, total)) * n));
  for (let i = 0; i < n; i++) {
    if (turn[i] < angleDeg) continue;
    let isMax = true;
    for (let k = -r; k <= r && isMax; k++) if (k && turn[((i + k) % n + n) % n] > turn[i]) isMax = false;
    if (isMax && (!corners.length || i - corners[corners.length - 1] > r)) corners.push(i);
  }
  if (corners.length > 1 && corners[0] + n - corners[corners.length - 1] <= r) corners.pop();
  return corners;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, s) => [a[0] * s, a[1] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const norm = (a) => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };

function bez(c, t) {
  const mt = 1 - t;
  return [
    mt * mt * mt * c[0][0] + 3 * mt * mt * t * c[1][0] + 3 * mt * t * t * c[2][0] + t * t * t * c[3][0],
    mt * mt * mt * c[0][1] + 3 * mt * mt * t * c[1][1] + 3 * mt * t * t * c[2][1] + t * t * t * c[3][1],
  ];
}
function bezD1(c, t) {
  const mt = 1 - t;
  return add(add(mul(sub(c[1], c[0]), 3 * mt * mt), mul(sub(c[2], c[1]), 6 * mt * t)), mul(sub(c[3], c[2]), 3 * t * t));
}
function bezD2(c, t) {
  return add(mul(add(sub(c[2], mul(c[1], 2)), c[0]), 6 * (1 - t)), mul(add(sub(c[3], mul(c[2], 2)), c[1]), 6 * t));
}

function chordParams(pts) {
  const u = [0];
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + dist(pts[i], pts[i - 1]));
  const L = u[u.length - 1] || 1;
  return u.map((x) => x / L);
}

function generateBezier(pts, u, t1, t2) {
  const p0 = pts[0], p3 = pts[pts.length - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < pts.length; i++) {
    const t = u[i], mt = 1 - t;
    const b0 = mt * mt * mt, b1 = 3 * mt * mt * t, b2 = 3 * mt * t * t, b3 = t * t * t;
    const A1 = mul(t1, b1), A2 = mul(t2, b2);
    c00 += dot(A1, A1); c01 += dot(A1, A2); c11 += dot(A2, A2);
    const tmp = sub(pts[i], add(mul(p0, b0 + b1), mul(p3, b2 + b3)));
    x0 += dot(A1, tmp); x1 += dot(A2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let a1 = 0, a2 = 0;
  if (Math.abs(det) > 1e-12) { a1 = (x0 * c11 - x1 * c01) / det; a2 = (c00 * x1 - c01 * x0) / det; }
  const segLen = dist(p0, p3);
  const eps = 1e-6 * segLen;
  if (a1 < eps || a2 < eps || a1 > segLen * 2 || a2 > segLen * 2) { a1 = a2 = segLen / 3; }
  return [p0, add(p0, mul(t1, a1)), add(p3, mul(t2, a2)), p3];
}

function maxError(pts, c, u) {
  let maxD = 0, split = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const d = dist(bez(c, u[i]), pts[i]);
    if (d > maxD) { maxD = d; split = i; }
  }
  return [maxD, split];
}

function reparam(c, pts, u) {
  return u.map((t, i) => {
    const d = sub(bez(c, t), pts[i]);
    const d1 = bezD1(c, t), d2 = bezD2(c, t);
    const num = dot(d, d1), den = dot(d1, d1) + dot(d, d2);
    if (Math.abs(den) < 1e-12) return t;
    return Math.min(1, Math.max(0, t - num / den));
  });
}

function fitCubic(pts, t1, t2, err, out, depth = 0) {
  if (pts.length === 2) {
    const d = dist(pts[0], pts[1]) / 3;
    out.push([pts[0], add(pts[0], mul(t1, d)), add(pts[1], mul(t2, d)), pts[1]]);
    return;
  }
  let u = chordParams(pts);
  let c = generateBezier(pts, u, t1, t2);
  let [e, split] = maxError(pts, c, u);
  if (e < err) { out.push(c); return; }
  if (e < err * 4) {
    for (let i = 0; i < 6; i++) {
      u = reparam(c, pts, u);
      c = generateBezier(pts, u, t1, t2);
      [e, split] = maxError(pts, c, u);
      if (e < err) { out.push(c); return; }
    }
  }
  if (depth > 12 || pts.length < 4) { out.push(c); return; }
  split = Math.max(1, Math.min(pts.length - 2, split));
  const tc = norm(sub(pts[split - 1], pts[split + 1]));
  fitCubic(pts.slice(0, split + 1), t1, tc, err, out, depth + 1);
  fitCubic(pts.slice(split), mul(tc, -1), t2, err, out, depth + 1);
}

function tangentAt(pts, i, dir, span = 3) {
  const n = pts.length;
  const j = Math.max(0, Math.min(n - 1, i + dir * span));
  return norm(sub(pts[j], pts[i]));
}

// Fit a closed polyline with cubic Beziers, breaking at corners.
export function fitClosed(P, { err = 0.6, cornerAngle = 55, cornerWin = 2.5 } = {}) {
  const n = P.length;
  const corners = findCorners(P, cornerWin, cornerAngle);
  const curves = [];
  if (!corners.length) {
    // smooth loop: split at two opposite points, matching tangents
    const a = 0, b = Math.floor(n / 2);
    const pA = [...P.slice(a, b + 1)], pB = [...P.slice(b), P[0]];
    const tA = norm(sub(P[1], P[n - 1])), tB = norm(sub(P[(b + 1) % n], P[b - 1]));
    fitCubic(pA, tA, mul(tB, -1), err, curves);
    fitCubic(pB, tB, mul(tA, -1), err, curves);
    return curves;
  }
  for (let k = 0; k < corners.length; k++) {
    const i0 = corners[k], i1 = corners[(k + 1) % corners.length];
    const seg = [];
    let i = i0;
    while (true) { seg.push(P[i]); if (i === i1 && seg.length > 1) break; i = (i + 1) % n; if (seg.length > n + 1) break; }
    if (seg.length < 2) continue;
    const span = Math.max(1, Math.min(3, Math.floor((seg.length - 1) / 3)));
    const t1 = tangentAt(seg, 0, 1, span), t2 = tangentAt(seg, seg.length - 1, -1, span);
    fitCubic(seg, t1, t2, err, curves);
  }
  return curves;
}

// Main entry: soft ink image -> list of contours, each a list of cubic Beziers [[p0,c1,c2,p3],...]
// in pixel coordinates (y down). minArea filters specks (in px^2).
export function traceGray(gray, { iso = 0.5, err = 0.6, minArea = 2, smooth = 1, cornerAngle = 55 } = {}) {
  const loops = marchingSquares(gray, iso);
  const contours = [];
  for (const flat of loops) {
    const d = dedupe(flat);
    if (d.length < 6) continue;
    if (Math.abs(signedArea(d)) < minArea) continue;
    let P = [];
    for (let i = 0; i < d.length; i += 2) P.push([d[i], d[i + 1]]);
    if (smooth) P = smoothClosed(P, smooth);
    contours.push(fitClosed(P, { err, cornerAngle }));
  }
  return contours;
}

// Convert traced contours to opentype-style path commands with a point transform.
export function contoursToCommands(contours, fn) {
  const cmds = [];
  for (const curves of contours) {
    if (!curves.length) continue;
    const [sx, sy] = fn(curves[0][0][0], curves[0][0][1]);
    cmds.push({ type: 'M', x: sx, y: sy });
    for (const c of curves) {
      const [x1, y1] = fn(c[1][0], c[1][1]);
      const [x2, y2] = fn(c[2][0], c[2][1]);
      const [x, y] = fn(c[3][0], c[3][1]);
      cmds.push({ type: 'C', x1, y1, x2, y2, x, y });
    }
    cmds.push({ type: 'Z' });
  }
  return cmds;
}
