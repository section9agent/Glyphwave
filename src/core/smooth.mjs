// Glyphwave: smooth, anti-aliased scaling for drawn letters, keeping their colours and effects.
//
// A cut-out letter is a small picture. Scaling it up the usual way makes soft, blocky edges.
// Here the letter is split into parts that scale differently:
//   - its outline (where it stops) is redrawn as a clean curve with a one-pixel soft edge at any size;
//   - letters drawn in a few flat colours (fill, outline, shadow) get each colour area redrawn the
//     same way, so the lines between colours stay sharp too;
//   - letters with gradients, textures or photos keep their colours, sampled smoothly;
//   - soft light outside the letter (glow, soft shadow) is kept and scaled smoothly.
// Works without a canvas, so it runs the same in the app and in tests.

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function blur(src, w, h, sigma) {
  if (sigma <= 0) return src.slice();
  const r = Math.max(1, Math.ceil(sigma * 2.5));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0;
    for (let i = -r; i <= r; i++) { const xx = x + i; if (xx >= 0 && xx < w) a += src[y * w + xx] * k[i + r]; }
    tmp[y * w + x] = a;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0;
    for (let i = -r; i <= r; i++) { const yy = y + i; if (yy >= 0 && yy < h) a += tmp[yy * w + x] * k[i + r]; }
    out[y * w + x] = a;
  }
  return out;
}

// Fill the colour of see-through pixels from the nearest solid ones, so scaling never pulls in
// the old background colour at the edges.
function spreadColour(rgba, w, h, keep) {
  const n = w * h;
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  const known = new Uint8Array(n);
  let any = 0;
  for (let p = 0; p < n; p++) if (keep[p]) any++;
  let frontier = [];
  for (let p = 0; p < n; p++) {
    R[p] = rgba[p * 4]; G[p] = rgba[p * 4 + 1]; B[p] = rgba[p * 4 + 2];
    if (any ? keep[p] : rgba[p * 4 + 3] > 12) { known[p] = 1; frontier.push(p); }
  }
  if (!frontier.length) return { R, G, B };
  // grow outward one ring at a time, averaging the known neighbours
  while (frontier.length) {
    const next = [];
    const add = new Map();
    for (const p of frontier) {
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (known[q]) continue;
        let e = add.get(q);
        if (!e) { e = [0, 0, 0, 0]; add.set(q, e); }
        e[0] += R[p]; e[1] += G[p]; e[2] += B[p]; e[3]++;
      }
    }
    for (const [q, e] of add) { R[q] = e[0] / e[3]; G[q] = e[1] / e[3]; B[q] = e[2] / e[3]; known[q] = 1; next.push(q); }
    frontier = next;
  }
  return { R, G, B };
}

// Does the letter use a few flat colours? Returns the colours, or null for gradients and textures.
const FLAT_MIN = +(globalThis.process?.env?.GW_FLAT_MIN || 0.4);
function flatPalette(R, G, B, alpha, w, h) {
  // judge only solid pixels that match their neighbours: edges between colours are always mixed
  const n = w * h, pts = [];
  let solid = 0;
  for (let p = 0; p < n; p++) {
    if (alpha[p] < 0.6) continue;
    solid++;
    const x = p % w, y = (p - x) / w;
    if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
    let flat = true;
    for (const q of [p - 1, p + 1, p - w, p + w]) {
      if (alpha[q] < 0.6 || Math.abs(R[q] - R[p]) + Math.abs(G[q] - G[p]) + Math.abs(B[q] - B[p]) > 30) { flat = false; break; }
    }
    if (flat) pts.push(p);
  }
  // mostly busy pixels: a texture or a photo, not flat colours
  if (pts.length < 20 || pts.length < solid * FLAT_MIN) return null;
  const step = Math.max(1, Math.floor(pts.length / 4000));
  const sample = pts.filter((_, i) => i % step === 0);
  const TOL = 14 * 14;
  for (let k = 1; k <= 6; k++) {
    // k-means++ style start: spread the starting colours out
    const cs = [[R[sample[0]], G[sample[0]], B[sample[0]]]];
    while (cs.length < k) {
      let best = -1, bd = -1;
      for (const p of sample) {
        let d = Infinity;
        for (const c of cs) d = Math.min(d, (R[p] - c[0]) ** 2 + (G[p] - c[1]) ** 2 + (B[p] - c[2]) ** 2);
        if (d > bd) { bd = d; best = p; }
      }
      cs.push([R[best], G[best], B[best]]);
    }
    for (let it = 0; it < 12; it++) {
      const acc = cs.map(() => [0, 0, 0, 0]);
      for (const p of sample) {
        let bi = 0, bd = Infinity;
        cs.forEach((c, i) => { const d = (R[p] - c[0]) ** 2 + (G[p] - c[1]) ** 2 + (B[p] - c[2]) ** 2; if (d < bd) { bd = d; bi = i; } });
        const a = acc[bi]; a[0] += R[p]; a[1] += G[p]; a[2] += B[p]; a[3]++;
      }
      acc.forEach((a, i) => { if (a[3]) cs[i] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
    }
    let close = 0;
    for (const p of sample) {
      let bd = Infinity;
      for (const c of cs) bd = Math.min(bd, (R[p] - c[0]) ** 2 + (G[p] - c[1]) ** 2 + (B[p] - c[2]) ** 2);
      if (bd <= TOL) close++;
    }
    if (close >= sample.length * 0.93) return cs;
  }
  return null;
}


// Work done once per letter, whatever size it is drawn at.
// img: { data: RGBA bytes (straight alpha), width, height }
export function prepareGlyph(img) {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const alpha = new Float32Array(n);
  for (let p = 0; p < n; p++) alpha[p] = data[p * 4 + 3] / 255;
  // Hard pixel steps (no anti-aliasing in the picture) need more rounding than soft edges.
  let edgePx = 0, softPx = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) {
    const a = alpha[y * w + x], b = alpha[y * w + x + 1];
    if ((a >= 0.5) !== (b >= 0.5)) { edgePx++; const lo = Math.min(a, b), hi = Math.max(a, b); if ((lo > 0.06 && lo < 0.5) || (hi < 0.94 && hi >= 0.5)) softPx++; }
  }
  const hard = edgePx > 10 && softPx < edgePx * 0.25;
  const sigma = hard ? 1.0 : 0.6;
  const shape = blur(alpha, w, h, sigma);
  // keep thin strokes: never let the smoothing drop a solid pixel below the edge level
  for (let p = 0; p < n; p++) if (alpha[p] >= 0.5 && shape[p] < 0.52) shape[p] = 0.52;
  // where the see-through part fades slowly (glow, soft shadow) a pixel's own colour is right;
  // at a sharp edge it may hold some of the old background, so the colour comes from inside instead
  const keep = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (alpha[p] >= 0.6) { keep[p] = 1; continue; }
    if (alpha[p] < 0.03) continue;
    const gx = (shape[y * w + Math.min(w - 1, x + 1)] - shape[y * w + Math.max(0, x - 1)]) / 2;
    const gy = (shape[Math.min(h - 1, y + 1) * w + x] - shape[Math.max(0, y - 1) * w + x]) / 2;
    if (Math.hypot(gx, gy) < 0.12) keep[p] = 1;
  }
  const { R, G, B } = spreadColour(data, w, h, keep);
  const palette = flatPalette(R, G, B, alpha, w, h);
  let layers = null;
  if (palette && palette.length > 1) {
    // soft share of each flat colour, so a mixed edge pixel sits partly in both areas
    const share = palette.map(() => new Float32Array(n));
    // A mixed edge pixel is matched against every pair of flat colours, because the nearest two
    // colours are not always the pair it is a mix of (mostly-yellow next to navy can sit closer
    // to pink than to navy), and picking the wrong pair makes stepped edges.
    const pairs = [];
    for (let i = 0; i < palette.length; i++) for (let j = i + 1; j < palette.length; j++) {
      const A = palette[i], Bc = palette[j];
      const vx = Bc[0] - A[0], vy = Bc[1] - A[1], vz = Bc[2] - A[2];
      pairs.push({ i, j, A, vx, vy, vz, L2: vx * vx + vy * vy + vz * vz || 1 });
    }
    for (let p = 0; p < n; p++) {
      let near = 0, dn = Infinity;
      palette.forEach((c, i) => {
        const d = (R[p] - c[0]) ** 2 + (G[p] - c[1]) ** 2 + (B[p] - c[2]) ** 2;
        if (d < dn) { dn = d; near = i; }
      });
      let best = null, br = dn, bt = 0;
      for (const q of pairs) {
        const t = clamp01(((R[p] - q.A[0]) * q.vx + (G[p] - q.A[1]) * q.vy + (B[p] - q.A[2]) * q.vz) / q.L2);
        if (t <= 0 || t >= 1) continue;
        const px = q.A[0] + q.vx * t - R[p], py = q.A[1] + q.vy * t - G[p], pz = q.A[2] + q.vz * t - B[p];
        const r = px * px + py * py + pz * pz;
        if (r < br) { br = r; best = q; bt = t; }
      }
      if (!best || br > 40 * 40) { share[near][p] = 1; continue; }
      share[best.i][p] = 1 - bt; share[best.j][p] = bt;
    }
    layers = palette.map((c, i) => ({ colour: c, field: blur(share[i], w, h, sigma) }));
  }
  return { w, h, shape, alpha, R, G, B, layers, flat: !!layers, colours: palette ? palette.length : 0, hard };
}

// Catmull-Rom weights and their slopes for a sample at fraction t.
function crw(t, out, d) {
  const t2 = t * t, t3 = t2 * t;
  out[0] = 0.5 * (-t3 + 2 * t2 - t);
  out[1] = 0.5 * (3 * t3 - 5 * t2 + 2);
  out[2] = 0.5 * (-3 * t3 + 4 * t2 + t);
  out[3] = 0.5 * (t3 - t2);
  d[0] = 0.5 * (-3 * t2 + 4 * t - 1);
  d[1] = 0.5 * (9 * t2 - 10 * t);
  d[2] = 0.5 * (-9 * t2 + 8 * t + 1);
  d[3] = 0.5 * (3 * t2 - 2 * t);
}

// Draw a prepared letter at outW × outH pixels. Returns { data, width, height } (straight alpha).
export function renderGlyph(prep, outW, outH) {
  outW = Math.max(1, Math.round(outW)); outH = Math.max(1, Math.round(outH));
  const scale = Math.sqrt((outW / prep.w) * (outH / prep.h));
  if (scale < 0.85) {
    // drawing smaller: draw bigger, then average down, so thin lines don't break up
    const f = Math.min(4, Math.ceil(1 / scale));
    return boxDown(renderGlyph(prep, outW * f, outH * f), f);
  }
  const { w, h, shape, alpha, R, G, B, layers } = prep;
  const sx = prep.w / outW, sy = prep.h / outH;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const wx = new Float64Array(4), wy = new Float64Array(4), dx = new Float64Array(4), dy = new Float64Array(4);
  const idx = new Int32Array(16);
  const ww = new Float64Array(16), gxw = new Float64Array(16), gyw = new Float64Array(16);
  const L = layers ? layers.length : 0;
  const lw = new Float64Array(L);
  // edge softness: one output pixel
  const edge = (v, gx, gy) => {
    const g = Math.max(Math.sqrt(gx * gx + gy * gy), 0.02);
    return clamp01(0.5 + ((v - 0.5) / g) * scale);
  };
  for (let oy = 0; oy < outH; oy++) {
    const v = (oy + 0.5) * sy - 0.5;
    const y0 = Math.floor(v);
    crw(v - y0, wy, dy);
    for (let ox = 0; ox < outW; ox++) {
      const u = (ox + 0.5) * sx - 0.5;
      const x0 = Math.floor(u);
      crw(u - x0, wx, dx);
      let k = 0;
      for (let j = 0; j < 4; j++) {
        const yy = Math.min(h - 1, Math.max(0, y0 - 1 + j));
        for (let i = 0; i < 4; i++) {
          const xx = Math.min(w - 1, Math.max(0, x0 - 1 + i));
          idx[k] = yy * w + xx; ww[k] = wx[i] * wy[j]; gxw[k] = dx[i] * wy[j]; gyw[k] = wx[i] * dy[j]; k++;
        }
      }
      let sv = 0, sgx = 0, sgy = 0, ar = 0;
      for (k = 0; k < 16; k++) { const p = idx[k], f = shape[p]; sv += f * ww[k]; sgx += f * gxw[k]; sgy += f * gyw[k]; ar += alpha[p] * ww[k]; }
      // a sharp edge gets redrawn crisp; a slow fade (glow, soft shadow) is scaled smoothly as it is
      const gl = Math.sqrt(sgx * sgx + sgy * sgy);
      const sharp = clamp01((gl - 0.12) / 0.14);
      let a;
      if (sv > 0.5 + 3 / scale && ar > 0.97) a = 1;
      else a = sharp * edge(sv, sgx, sgy) + (1 - sharp) * clamp01(ar);
      if (a <= 0.002) continue;
      let r = 0, g = 0, b = 0;
      {
        // smooth colour from the spread-out colour picture
        for (k = 0; k < 16; k++) { const p = idx[k], c = ww[k]; r += R[p] * c; g += G[p] * c; b += B[p] * c; }
        if (L) {
          // flat colours: redraw each colour area with a clean edge, and use the smooth colour only in gaps
          let sum = 0;
          for (let l = 0; l < L; l++) {
            const f = layers[l].field;
            let lv = 0, lgx = 0, lgy = 0;
            for (k = 0; k < 16; k++) { const q = f[idx[k]]; lv += q * ww[k]; lgx += q * gxw[k]; lgy += q * gyw[k]; }
            lw[l] = lv < 0.5 - 3 / scale ? 0 : edge(lv, lgx, lgy);
            sum += lw[l];
          }
          if (sum > 0) {
            let fr = 0, fg = 0, fb = 0;
            for (let l = 0; l < L; l++) { const c = layers[l].colour, t = lw[l] / sum; fr += c[0] * t; fg += c[1] * t; fb += c[2] * t; }
            const t = Math.min(1, sum / 0.6);
            r = fr * t + r * (1 - t); g = fg * t + g * (1 - t); b = fb * t + b * (1 - t);
          }
        }
        r = Math.max(0, Math.min(255, r)); g = Math.max(0, Math.min(255, g)); b = Math.max(0, Math.min(255, b));
      }
      const o = (oy * outW + ox) * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a * 255;
    }
  }
  return { data: out, width: outW, height: outH };
}

function boxDown(img, f) {
  const W = Math.floor(img.width / f), H = Math.floor(img.height / f);
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) {
      const o = ((y * f + j) * img.width + x * f + i) * 4, al = img.data[o + 3];
      r += img.data[o] * al; g += img.data[o + 1] * al; b += img.data[o + 2] * al; a += al;
    }
    const o = (y * W + x) * 4;
    if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a / (f * f); }
  }
  return { data: out, width: W, height: H };
}

// Composite a layout with smooth letters. preps: { [ch]: prepared letter }.
export function renderLayoutSmooth(layout, preps, cache = null) {
  const { width: W, height: H } = layout;
  const acc = new Float32Array(W * H * 4);
  for (const it of layout.items) {
    const prep = preps[it.ch]; if (!prep) continue;
    const ow = Math.max(1, Math.round(it.w)), oh = Math.max(1, Math.round(it.h));
    const key = it.ch + '|' + ow + 'x' + oh;
    let g = cache && cache.get(key);
    if (!g) { g = renderGlyph(prep, ow, oh); if (cache) cache.set(key, g); }
    const x0 = Math.round(it.x), y0 = Math.round(it.y);
    for (let y = 0; y < g.height; y++) {
      const Y = y0 + y; if (Y < 0 || Y >= H) continue;
      for (let x = 0; x < g.width; x++) {
        const X = x0 + x; if (X < 0 || X >= W) continue;
        const s = (y * g.width + x) * 4, a = g.data[s + 3] / 255;
        if (!a) continue;
        const o = (Y * W + X) * 4;
        for (let c = 0; c < 3; c++) acc[o + c] = g.data[s + c] * a + acc[o + c] * (1 - a);
        acc[o + 3] = a + acc[o + 3] * (1 - a);
      }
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
