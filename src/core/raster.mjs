// Glyphwave core: grayscale raster helpers.
// A "Gray" is { width, height, data: Float32Array } with values 0..1.
// By convention in this app, 1 = ink (foreground), 0 = background.

export function makeGray(width, height, fill = 0) {
  const data = new Float32Array(width * height);
  if (fill) data.fill(fill);
  return { width, height, data };
}

// RGBA (Uint8ClampedArray like ImageData) -> luminance 0..1 (1 = white)
export function luminance(rgba, width, height) {
  const out = makeGray(width, height);
  const d = out.data;
  for (let i = 0, j = 0; j < d.length; i += 4, j++) {
    const a = rgba[i + 3] / 255;
    // composite on white so transparent pixels count as background
    const r = rgba[i] * a + 255 * (1 - a);
    const g = rgba[i + 1] * a + 255 * (1 - a);
    const b = rgba[i + 2] * a + 255 * (1 - a);
    d[j] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  return out;
}

export function crop(img, x, y, w, h) {
  x = Math.max(0, Math.floor(x)); y = Math.max(0, Math.floor(y));
  w = Math.min(img.width - x, Math.ceil(w)); h = Math.min(img.height - y, Math.ceil(h));
  const out = makeGray(w, h);
  for (let j = 0; j < h; j++) {
    const src = (y + j) * img.width + x;
    out.data.set(img.data.subarray(src, src + w), j * w);
  }
  return out;
}

export function invert(img) {
  const out = makeGray(img.width, img.height);
  for (let i = 0; i < img.data.length; i++) out.data[i] = 1 - img.data[i];
  return out;
}

// Otsu threshold on 0..1 values
export function otsu(img) {
  const bins = 256, hist = new Float64Array(bins);
  const d = img.data;
  for (let i = 0; i < d.length; i++) hist[Math.min(255, Math.max(0, Math.round(d[i] * 255)))]++;
  const total = d.length;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 127;
  for (let i = 0; i < bins; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = i; }
  }
  return (thr + 0.5) / 255;
}

// Turn luminance into an "ink" image (1 = ink). Decides polarity from the border
// unless `polarity` is 'dark' (dark text on light) or 'light' (light text on dark).
// Returns { ink: Gray (soft 0..1), mask: Uint8Array (binary), threshold, darkText }
export function inkFromLuminance(lum, { threshold = null, polarity = 'auto', weak: options_weak = 0.15 } = {}) {
  const thr = threshold == null ? otsu(lum) : threshold;
  let darkText;
  if (polarity === 'dark') darkText = true;
  else if (polarity === 'light') darkText = false;
  else {
    // majority of border pixels is background
    let above = 0, n = 0;
    const { width: w, height: h, data: d } = lum;
    for (let x = 0; x < w; x++) { above += d[x] > thr; above += d[(h - 1) * w + x] > thr; n += 2; }
    for (let y = 1; y < h - 1; y++) { above += d[y * w] > thr; above += d[y * w + w - 1] > thr; n += 2; }
    darkText = above >= n / 2;
  }
  const ink = makeGray(lum.width, lum.height);
  const mask = new Uint8Array(lum.data.length);
  // soft ink: stretch around the threshold so antialiased edges keep partial values
  let lo = 1, hi = 0;
  for (const v of lum.data) { if (v < lo) lo = v; if (v > hi) hi = v; }
  // Hysteresis: pixels clearly on the ink side of Otsu are "strong"; pixels part-way between
  // the threshold and the background level are "weak" and kept only when touching strong ink.
  // This keeps faint hairlines (thin serifs, fine strokes) attached to their letters.
  let bgSum = 0, bgN = 0;
  for (const v of lum.data) if (darkText ? v >= thr : v <= thr) { bgSum += v; bgN++; }
  const bgLevel = bgN ? bgSum / bgN : (darkText ? 1 : 0);
  const weakThr = thr + (bgLevel - thr) * (options_weak ?? 0.45);
  for (let i = 0; i < lum.data.length; i++) {
    const v = lum.data[i];
    const isInk = darkText ? v < thr : v > thr;
    mask[i] = isInk ? 1 : 0;
    let s;
    if (darkText) s = (hi - v) / Math.max(1e-6, hi - lo);
    else s = (v - lo) / Math.max(1e-6, hi - lo);
    ink.data[i] = Math.min(1, Math.max(0, s));
  }
  if (options_weak > 0) {
    const { width: w, height: h } = lum;
    const isWeak = (i) => !mask[i] && (darkText ? lum.data[i] < weakThr : lum.data[i] > weakThr);
    const stack = [];
    for (let i = 0; i < mask.length; i++) if (mask[i] === 1) stack.push(i);
    while (stack.length) {
      const p = stack.pop(); const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (isWeak(q)) { mask[q] = 2; stack.push(q); }
      }
    }
    for (let i = 0; i < mask.length; i++) if (mask[i]) mask[i] = 1;
  }
  return { ink, mask, threshold: thr, darkText };
}

export function boxBlur(img, r) {
  if (r <= 0) return { width: img.width, height: img.height, data: Float32Array.from(img.data) };
  const { width: w, height: h } = img;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += img.data[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / (2 * r + 1);
      acc += img.data[y * w + Math.min(w - 1, x + r + 1)] - img.data[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return { width: w, height: h, data: out };
}

// Small gaussian blur (separable), sigma in pixels.
export function gaussBlur(img, sigma) {
  if (sigma <= 0.05) return { width: img.width, height: img.height, data: Float32Array.from(img.data) };
  const r = Math.ceil(sigma * 3);
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const { width: w, height: h } = img;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0;
    for (let i = -r; i <= r; i++) a += k[i + r] * img.data[y * w + Math.min(w - 1, Math.max(0, x + i))];
    tmp[y * w + x] = a;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0;
    for (let i = -r; i <= r; i++) a += k[i + r] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
    out[y * w + x] = a;
  }
  return { width: w, height: h, data: out };
}

// Area-averaging resample of a region of `img` into an outW x outH image.
// (sx, sy, sw, sh) is the source rectangle in (possibly fractional) pixels.
export function resampleArea(img, sx, sy, sw, sh, outW, outH) {
  const out = makeGray(outW, outH);
  const fx = sw / outW, fy = sh / outH;
  for (let oy = 0; oy < outH; oy++) {
    const y0 = sy + oy * fy, y1 = y0 + fy;
    for (let ox = 0; ox < outW; ox++) {
      const x0 = sx + ox * fx, x1 = x0 + fx;
      let acc = 0, area = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
        const wy = Math.min(y1, yy + 1) - Math.max(y0, yy);
        if (wy <= 0) continue;
        for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
          const wx = Math.min(x1, xx + 1) - Math.max(x0, xx);
          if (wx <= 0) continue;
          const v = (xx >= 0 && yy >= 0 && xx < img.width && yy < img.height) ? img.data[yy * img.width + xx] : 0;
          acc += v * wx * wy; area += wx * wy;
        }
      }
      out.data[oy * outW + ox] = area ? acc / area : 0;
    }
  }
  return out;
}

export function bilinear(img, x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const g = (xx, yy) => (xx >= 0 && yy >= 0 && xx < img.width && yy < img.height) ? img.data[yy * img.width + xx] : 0;
  return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
}

// Scale an image by factor using bilinear sampling (good for upsampling).
export function scaleBilinear(img, factor) {
  const w = Math.max(1, Math.round(img.width * factor)), h = Math.max(1, Math.round(img.height * factor));
  const out = makeGray(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    out.data[y * w + x] = bilinear(img, (x + 0.5) / factor - 0.5, (y + 0.5) / factor - 0.5);
  }
  return out;
}

// Exact squared Euclidean distance transform (Felzenszwalb & Huttenlocher).
// `isFeature(i)` -> true for pixels that are distance 0. Returns Float32Array of distances.
export function edt(width, height, isFeature) {
  const INF = 1e20;
  const f = new Float64Array(Math.max(width, height));
  const dist = new Float64Array(width * height);
  for (let i = 0; i < width * height; i++) dist[i] = isFeature(i) ? 0 : INF;
  const v = new Int32Array(Math.max(width, height));
  const z = new Float64Array(Math.max(width, height) + 1);
  const d = new Float64Array(Math.max(width, height));
  const pass = (n) => {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s;
      while (true) {
        const r = v[k];
        s = ((f[q] + q * q) - (f[r] + r * r)) / (2 * q - 2 * r);
        if (s <= z[k]) { k--; if (k < 0) { k = 0; break; } } else break;
      }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const r = v[k];
      d[q] = (q - r) * (q - r) + f[r];
    }
  };
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = dist[y * width + x];
    pass(height);
    for (let y = 0; y < height; y++) dist[y * width + x] = d[y];
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) f[x] = dist[y * width + x];
    pass(width);
    for (let x = 0; x < width; x++) dist[y * width + x] = d[x];
  }
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = Math.sqrt(dist[i]);
  return out;
}

// Signed distance (positive inside ink) from a soft ink image, threshold 0.5.
export function signedDistance(img) {
  const { width: w, height: h, data } = img;
  const outside = edt(w, h, (i) => data[i] >= 0.5); // distance to nearest ink, for background pixels
  const inside = edt(w, h, (i) => data[i] < 0.5);   // distance to nearest background, for ink pixels
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = data[i] >= 0.5 ? inside[i] - 0.5 : -(outside[i] - 0.5);
  return out;
}

// Rotate an RGBA image by angle (radians) around its center, expanding the canvas.
export function rotateRGBA(rgba, w, h, angle, bg = [255, 255, 255, 0]) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const nw = Math.ceil(Math.abs(w * c) + Math.abs(h * s));
  const nh = Math.ceil(Math.abs(w * s) + Math.abs(h * c));
  const out = new Uint8ClampedArray(nw * nh * 4);
  const cx = w / 2, cy = h / 2, ncx = nw / 2, ncy = nh / 2;
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const dx = x + 0.5 - ncx, dy = y + 0.5 - ncy;
    const sx = c * dx + s * dy + cx - 0.5, sy = -s * dx + c * dy + cy - 0.5;
    const o = (y * nw + x) * 4;
    const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
    for (let ch = 0; ch < 4; ch++) {
      const g = (xx, yy) => (xx >= 0 && yy >= 0 && xx < w && yy < h) ? rgba[(yy * w + xx) * 4 + ch] : bg[ch];
      out[o + ch] = (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
    }
  }
  return { data: out, width: nw, height: nh };
}
