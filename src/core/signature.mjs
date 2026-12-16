// Glyphwave core: compact shape signatures for glyphs, and how to compare them.
import { resampleArea, makeGray } from './raster.mjs';

export const SIG = 32; // signature grid size

// Fit a soft ink image (Gray, 1 = ink) into a SIG x SIG grid keeping its aspect ratio,
// centered. Returns Uint8Array(SIG*SIG) 0..255.
export function makeSignature(gray) {
  // tight bounds of ink
  const { width: w, height: h, data } = gray;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[y * w + x] > 0.25) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return new Uint8Array(SIG * SIG);
  x1++; y1++;
  const bw = x1 - x0, bh = y1 - y0;
  const side = Math.max(bw, bh);
  const sx = x0 - (side - bw) / 2, sy = y0 - (side - bh) / 2;
  const small = resampleArea(gray, sx, sy, side, side, SIG, SIG);
  const out = new Uint8Array(SIG * SIG);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.min(1, small.data[i]) * 255);
  return out;
}

// Simple metrics of a glyph image: bbox (px), ink area, perimeter-based stroke width.
export function glyphMetrics(gray) {
  const { width: w, height: h, data } = gray;
  let x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0, perim = 0;
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] >= 0.5;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    area += Math.min(1, data[y * w + x]);
    if (!on(x, y)) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (!on(x - 1, y)) perim++; if (!on(x + 1, y)) perim++; if (!on(x, y - 1)) perim++; if (!on(x, y + 1)) perim++;
  }
  if (x1 < 0) return { w: 0, h: 0, area: 0, stroke: 0 };
  // pixel-step perimeter overestimates curved/diagonal edges by ~1.27 (4/pi)
  const stroke = perim ? (2 * area) / (perim / 1.27) : 0;
  return { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1, area, stroke };
}

// Chamfer (3-4) distance transform of a binarized signature, returned in pixel units.
export function chamferDT(sig, thr = 96) {
  const N = SIG, INF = 1e9;
  const d = new Float32Array(N * N);
  for (let i = 0; i < d.length; i++) d[i] = sig[i] >= thr ? 0 : INF;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; let v = d[i];
    if (x > 0) v = Math.min(v, d[i - 1] + 3);
    if (y > 0) {
      v = Math.min(v, d[i - N] + 3);
      if (x > 0) v = Math.min(v, d[i - N - 1] + 4);
      if (x < N - 1) v = Math.min(v, d[i - N + 1] + 4);
    }
    d[i] = v;
  }
  for (let y = N - 1; y >= 0; y--) for (let x = N - 1; x >= 0; x--) {
    const i = y * N + x; let v = d[i];
    if (x < N - 1) v = Math.min(v, d[i + 1] + 3);
    if (y < N - 1) {
      v = Math.min(v, d[i + N] + 3);
      if (x < N - 1) v = Math.min(v, d[i + N + 1] + 4);
      if (x > 0) v = Math.min(v, d[i + N - 1] + 4);
    }
    d[i] = v;
  }
  for (let i = 0; i < d.length; i++) d[i] = Math.min(d[i], 60) / 3;
  return d;
}

// Prepared signature: raw grid + distance transform + ink mass.
export function prepare(sig) {
  let mass = 0;
  for (let i = 0; i < sig.length; i++) mass += sig[i];
  return { sig, dt: chamferDT(sig), mass: mass / 255 };
}

// Shape distance between two prepared signatures (lower is more alike).
// Symmetric, ink-weighted chamfer distance plus a small ink-mass term.
export function shapeDistance(a, b) {
  let sa = 0, wa = 0, sb = 0, wb = 0;
  const A = a.sig, B = b.sig, dA = a.dt, dB = b.dt;
  for (let i = 0; i < A.length; i++) {
    const va = A[i], vb = B[i];
    if (va) { sa += va * dB[i]; wa += va; }
    if (vb) { sb += vb * dA[i]; wb += vb; }
  }
  const cham = (wa ? sa / wa : 10) + (wb ? sb / wb : 10);
  const massTerm = Math.abs(Math.log((a.mass + 4) / (b.mass + 4)));
  return cham + 1.5 * massTerm;
}

export function sigToGray(sig) {
  const g = makeGray(SIG, SIG);
  for (let i = 0; i < sig.length; i++) g.data[i] = sig[i] / 255;
  return g;
}
