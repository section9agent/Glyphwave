// Putting a set of single-letter pictures onto one sheet, so the normal letter tools can work on it.
// Pictures that all have the same size are placed as they are (their own margins keep each letter's
// height and baseline). Pictures cropped tight to each letter are lined up on a shared baseline,
// with letters like g, p, y hanging below it and dashes or quotes raised, as they would be in a font.

const DESC = new Set([...'gjpqyÇçµ']);
const MID = new Set([...'-=+~×÷•–—·']);
const TOP = new Set([...'"\'^`‘’“”°*ºª']);
const TALL = new Set([...'()[]{}|/\\@$§¶']);
const XH = [...'acemnorsuvwxz'];

const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

// What part of a picture is the letter: { x0, y0, x1, y1 } or null when it is empty.
export function letterBounds(img, bg) {
  const { width: w, height: h, data } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const on = bg ? (data[i + 3] > 40 && Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) > 72) : data[i + 3] > 40;
    if (on) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

// Is the picture see-through around the letter, or drawn on a solid background?
export function pictureBackground(img) {
  const { width: w, height: h, data } = img;
  let clear = 0, n = 0;
  for (let i = 3; i < data.length; i += 4 * 7) { n++; if (data[i] < 128) clear++; }
  if (clear > n * 0.05) return { transparent: true, colour: null };
  const pts = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1], [w >> 1, 0], [0, h >> 1], [w - 1, h >> 1], [w >> 1, h - 1]];
  const cs = pts.map(([x, y]) => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2]]; });
  return { transparent: false, colour: [0, 1, 2].map((c) => median(cs.map((v) => v[c]))) };
}

// images: [{ width, height, data }] (straight RGBA), names: [ch or null].
// mode 'alpha' keeps see-through pictures see-through (Lettering); 'ink' puts everything on a plain
// light or dark background (Font Maker).
// Returns { width, height, data, cells: [{ x0, y0, x1, y1 }], sameSize, empty: [index] }
export function composeLetterSheet(images, names, { mode = 'alpha', cols = 0 } = {}) {
  const n = images.length;
  const bgs = images.map(pictureBackground);
  const transparent = bgs.filter((b) => b.transparent).length >= n / 2;
  const solid = bgs.filter((b) => !b.transparent).map((b) => b.colour);
  const sheetBg = transparent ? null : [0, 1, 2].map((c) => median(solid.map((v) => v[c])));
  const bounds = images.map((im, i) => letterBounds(im, bgs[i].transparent ? null : bgs[i].colour));
  const empty = bounds.map((b, i) => (b ? -1 : i)).filter((i) => i >= 0);

  // same size: most pictures share one width and height
  const key = (im) => `${Math.round(im.width / 3)}x${Math.round(im.height / 3)}`;
  const counts = new Map();
  images.forEach((im) => counts.set(key(im), (counts.get(key(im)) || 0) + 1));
  const sameSize = n > 1 && Math.max(...counts.values()) >= n * 0.8;

  // where each letter goes inside its cell: { ox, oy, src: { x0, y0, x1, y1 } }
  let cellW, cellH;
  const place = [];
  if (sameSize) {
    cellW = Math.max(...images.map((im) => im.width));
    cellH = Math.max(...images.map((im) => im.height));
    images.forEach((im) => place.push({ ox: 0, oy: 0, src: { x0: 0, y0: 0, x1: im.width, y1: im.height } }));
  } else {
    const hOf = (i) => (bounds[i] ? bounds[i].y1 - bounds[i].y0 : 0);
    const wOf = (i) => (bounds[i] ? bounds[i].x1 - bounds[i].x0 : 0);
    const isPlain = (ch) => ch && [...ch].length === 1 && !DESC.has(ch) && !MID.has(ch) && !TOP.has(ch) && !TALL.has(ch) && ch !== ',' && ch !== ';' && ch !== '.' && ch !== ':' && ch !== '_';
    const caps = images.map((_, i) => i).filter((i) => bounds[i] && /[A-Z0-9]/.test(names[i] || ''));
    const plain = images.map((_, i) => i).filter((i) => bounds[i] && isPlain(names[i]));
    const capH = median(caps.map(hOf)) || median(plain.map(hOf)) || median(images.map((_, i) => hOf(i)).filter(Boolean)) || 1;
    const xs = images.map((_, i) => i).filter((i) => bounds[i] && XH.includes(names[i]));
    const xh = median(xs.map(hOf)) || Math.round(capH * 0.68);
    // vertical position of each letter's top, measured from the baseline (negative is above)
    const tops = images.map((_, i) => {
      if (!bounds[i]) return 0;
      const h = hOf(i), ch = names[i] || '';
      if (DESC.has(ch)) return h > xh * 1.15 ? -xh : -h;
      if (ch === ';') return -xh;
      if (ch === ',') return -Math.round(h * 0.6);
      if (ch === '_') return Math.round(capH * 0.08);
      if (MID.has(ch)) return Math.round(-xh / 2 - h / 2);
      if (TOP.has(ch)) return -capH;
      if (TALL.has(ch)) return Math.round(-capH / 2 - h / 2);
      return -h;
    });
    const above = Math.max(capH, ...tops.map((t) => -t));
    const below = Math.max(0, ...images.map((_, i) => tops[i] + hOf(i)));
    cellW = Math.max(1, ...images.map((_, i) => wOf(i)));
    cellH = above + below;
    images.forEach((_, i) => {
      const b = bounds[i] || { x0: 0, y0: 0, x1: 0, y1: 0 };
      place.push({ ox: Math.round((cellW - wOf(i)) / 2), oy: above + tops[i], src: b });
    });
  }
  const gap = Math.max(16, Math.round(Math.max(cellW, cellH) * 0.3));
  const C = cols || Math.min(n, n <= 16 ? n : n <= 40 ? 10 : 13);
  const R = Math.ceil(n / C);
  const W = gap + C * (cellW + gap), H = gap + R * (cellH + gap);
  const out = new Uint8ClampedArray(W * H * 4);
  // background
  let fill = null;
  if (mode === 'ink') {
    if (sheetBg) fill = sheetBg;
    else {
      // see-through pictures on paper: light paper for dark letters, dark paper for light ones
      let lum = 0, cnt = 0;
      images.forEach((im) => { for (let i = 0; i < im.data.length; i += 4 * 5) if (im.data[i + 3] > 128) { lum += 0.299 * im.data[i] + 0.587 * im.data[i + 1] + 0.114 * im.data[i + 2]; cnt++; } });
      fill = cnt && lum / cnt > 150 ? [0, 0, 0] : [255, 255, 255];
    }
  } else if (sheetBg) fill = sheetBg;
  if (fill) for (let i = 0; i < W * H; i++) { out[i * 4] = fill[0]; out[i * 4 + 1] = fill[1]; out[i * 4 + 2] = fill[2]; out[i * 4 + 3] = 255; }
  const cells = [];
  images.forEach((im, k) => {
    const cx = gap + (k % C) * (cellW + gap), cy = gap + Math.floor(k / C) * (cellH + gap);
    cells.push({ x0: cx - (gap >> 1), y0: cy - (gap >> 1), x1: cx + cellW + (gap >> 1), y1: cy + cellH + (gap >> 1) });
    const p = place[k], s = p.src;
    // a solid picture in a see-through sheet, or the other way round, gets its own background cleared
    // so the sheet stays one kind
    const ownBg = bgs[k];
    const clearOwn = !ownBg.transparent && (!fill || Math.abs(ownBg.colour[0] - fill[0]) + Math.abs(ownBg.colour[1] - fill[1]) + Math.abs(ownBg.colour[2] - fill[2]) > 36);
    for (let y = s.y0; y < s.y1; y++) {
      const ty = cy + p.oy + (y - s.y0);
      if (ty < 0 || ty >= H) continue;
      for (let x = s.x0; x < s.x1; x++) {
        const tx = cx + p.ox + (x - s.x0);
        if (tx < 0 || tx >= W) continue;
        const si = (y * im.width + x) * 4, di = (ty * W + tx) * 4;
        let a = im.data[si + 3] / 255;
        if (clearOwn) {
          // a picture whose background differs from the sheet's: treat its own background colour as see-through
          const bc = ownBg.colour;
          const d = Math.abs(im.data[si] - bc[0]) + Math.abs(im.data[si + 1] - bc[1]) + Math.abs(im.data[si + 2] - bc[2]);
          a *= Math.min(1, Math.max(0, (d - 30) / 90));
        }
        if (fill) {
          for (let c = 0; c < 3; c++) out[di + c] = im.data[si + c] * a + out[di + c] * (1 - a);
          out[di + 3] = 255;
        } else {
          out[di] = im.data[si]; out[di + 1] = im.data[si + 1]; out[di + 2] = im.data[si + 2]; out[di + 3] = a * 255;
        }
      }
    }
  });
  return { width: W, height: H, data: out, cells, sameSize, empty, cols: C };
}
