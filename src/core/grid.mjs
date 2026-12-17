// Glyphwave core: character-map sheets where every letter sits in its own cell of a ruled grid.
// Finds the ruled lines, takes them out of the ink, and gives back one letter per cell, leaving
// out the small grey labels (letter name, character code) that such sheets print in the corners.
import { connectedComponents } from './components.mjs';

// Longest run of "on" values, allowing short gaps (JPEG noise, dotted lines).
function longestRun(get, n, gap = 3) {
  let best = 0, bestS = 0, bestE = 0, start = -1, last = -1;
  for (let i = 0; i < n; i++) {
    if (!get(i)) continue;
    if (start < 0 || i - last > gap + 1) start = i;
    last = i;
    if (last - start + 1 > best) { best = last - start + 1; bestS = start; bestE = last + 1; }
  }
  return { len: best, s: bestS, e: bestE };
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; }

// lum: Gray {width,height,data 0..1}. Returns null when there is no grid.
// A grid line is a thin band of pixels that differ clearly from the background and run for a
// long stretch (at least minFrac of the picture) across or down.
export function findGrid(lum, { minFrac = 0.3, contrast = 0.12 } = {}) {
  const { width: W, height: H, data } = lum;
  if (W < 20 || H < 20) return null;
  const bg = median(sampleEvery(data, Math.max(1, Math.floor(data.length / 20000))));
  const on = new Uint8Array(W * H);
  for (let i = 0; i < on.length; i++) on[i] = Math.abs(data[i] - bg) > contrast ? 1 : 0;
  const maxThick = Math.max(4, Math.round(Math.min(W, H) * 0.012));
  const lines = (dir) => {
    const n = dir === 'h' ? H : W, len = dir === 'h' ? W : H;
    const runs = [];
    for (let k = 0; k < n; k++) {
      const r = dir === 'h' ? longestRun((x) => on[k * W + x], W) : longestRun((y) => on[y * W + k], H);
      runs.push(r.len >= minFrac * len ? r : null);
    }
    const out = [];
    for (let k = 0; k < n; k++) {
      if (!runs[k]) continue;
      let e = k; while (e + 1 < n && runs[e + 1]) e++;
      const thick = e - k + 1;
      if (thick <= maxThick) {
        let s = Infinity, f = -Infinity;
        for (let j = k; j <= e; j++) { s = Math.min(s, runs[j].s); f = Math.max(f, runs[j].e); }
        out.push({ t0: k, t1: e + 1, pos: (k + e + 1) / 2, s, e: f });
      }
      k = e;
    }
    return out;
  };
  let hs = lines('h'), vs = lines('v');
  if (hs.length < 2 || vs.length < 2) return null;
  // add a missing outer border when the edge of the picture is about one cell away
  const addEdges = (ls, size, dir) => {
    const gaps = []; for (let i = 1; i < ls.length; i++) gaps.push(ls[i].pos - ls[i - 1].pos);
    const g = median(gaps);
    if (!g) return ls;
    const out = [...ls];
    const span = dir === 'h' ? { s: 0, e: W } : { s: 0, e: H };
    if (ls[0].pos > g * 0.8 && ls[0].pos < g * 1.2) out.unshift({ t0: 0, t1: 0, pos: 0, ...span, edge: true });
    const tail = size - ls[ls.length - 1].pos;
    if (tail > g * 0.8 && tail < g * 1.2) out.push({ t0: size, t1: size, pos: size, ...span, edge: true });
    return out;
  };
  hs = addEdges(hs, H, 'h'); vs = addEdges(vs, W, 'v');
  // cells between neighbouring lines, kept only where the ruling actually covers them
  const cells = [];
  for (let r = 0; r + 1 < hs.length; r++) for (let c = 0; c + 1 < vs.length; c++) {
    const top = hs[r], bot = hs[r + 1], lef = vs[c], rig = vs[c + 1];
    const x0 = lef.t1, x1 = rig.t0, y0 = top.t1, y1 = bot.t0;
    if (x1 - x0 < 6 || y1 - y0 < 6) continue;
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const hCover = (L) => mx >= L.s - 2 && mx <= L.e + 2;
    const vCover = (L) => my >= L.s - 2 && my <= L.e + 2;
    if (!(hCover(top) || hCover(bot)) || !(vCover(lef) || vCover(rig))) continue;
    cells.push({ row: r, col: c, x0, y0, x1, y1 });
  }
  if (cells.length < 2) return null;
  // pixels that belong to the ruled lines (a little wider, to swallow antialiasing)
  const lineMask = new Uint8Array(W * H);
  for (const L of hs) if (!L.edge) for (let y = Math.max(0, L.t0 - 1); y < Math.min(H, L.t1 + 1); y++) for (let x = Math.max(0, L.s - 1); x < Math.min(W, L.e + 1); x++) lineMask[y * W + x] = 1;
  for (const L of vs) if (!L.edge) for (let x = Math.max(0, L.t0 - 1); x < Math.min(W, L.t1 + 1); x++) for (let y = Math.max(0, L.s - 1); y < Math.min(H, L.e + 1); y++) lineMask[y * W + x] = 1;
  return { rows: hs, cols: vs, cells, lineMask, width: W, height: H };
}

function sampleEvery(data, step) { const out = []; for (let i = 0; i < data.length; i += step) out.push(data[i]); return out; }

// Which cell holds the point (x, y)? Returns the cell or null.
export function cellAt(grid, x, y) {
  for (const c of grid.cells) if (x >= c.x0 - 2 && x < c.x1 + 2 && y >= c.y0 - 2 && y < c.y1 + 2) return c;
  return null;
}

// mask: Uint8Array of ink pixels; strength: Float32Array 0..1 of how strongly each pixel differs
// from the background (used to tell solid letters from the lighter grey labels).
// Returns { labels, comps, glyphs } with one glyph per cell that has a letter in it.
export function glyphsFromGrid(grid, mask, strength) {
  const { width: W, height: H } = grid;
  const m = new Uint8Array(W * H);
  for (let i = 0; i < m.length; i++) m[i] = mask[i] && !grid.lineMask[i] ? 1 : 0;
  const { labels, comps } = connectedComponents(m, W, H);
  // average strength of each shape
  const sum = new Float64Array(comps.length);
  for (let i = 0; i < labels.length; i++) if (labels[i] >= 0) sum[labels[i]] += strength[i];
  comps.forEach((c) => { c.strength = sum[c.id] / Math.max(1, c.area); });
  const byCell = new Map();
  for (const c of comps) {
    const cell = cellAt(grid, (c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2);
    if (!cell) continue;
    const cw = cell.x1 - cell.x0, ch = cell.y1 - cell.y0;
    if (c.area < Math.max(4, cw * ch * 0.0006)) continue; // specks
    if (!byCell.has(cell)) byCell.set(cell, []);
    byCell.get(cell).push(c);
  }
  // a small shape tucked into a corner of the cell looks like a printed label
  const corner = (c, cell) => {
    const cw = cell.x1 - cell.x0, ch = cell.y1 - cell.y0;
    const small = (c.y1 - c.y0) < ch * 0.25 && (c.x1 - c.x0) < cw * 0.4;
    const vert = c.y0 >= cell.y0 + ch * 0.62 || c.y1 <= cell.y0 + ch * 0.38;
    const horiz = c.x1 <= cell.x0 + cw * 0.4 || c.x0 >= cell.x0 + cw * 0.55;
    return small && vert && horiz;
  };
  // how strong is real letter ink on this sheet? (biggest non-corner shape of each cell)
  const mains = [];
  for (const [cell, cs] of byCell) {
    const central = cs.filter((c) => !corner(c, cell)).sort((a, b) => b.area - a.area);
    if (central.length) mains.push(central[0].strength);
  }
  const ref = median(mains) || 1;
  const glyphs = [];
  const dropped = [];
  for (const [cell, cs] of byCell) {
    const hasCentral = cs.some((c) => !corner(c, cell));
    const bigArea = Math.max(...cs.map((c) => c.area));
    const keep = cs.filter((c) => {
      const lighter = c.strength < ref * 0.72;
      if (corner(c, cell) && (lighter || hasCentral)) { dropped.push(c.id); return false; }
      if (lighter && c.area < bigArea * 0.15) { dropped.push(c.id); return false; }
      return true;
    });
    if (!keep.length) continue;
    const g = { id: keep[0].id, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, area: 0, members: [],
      line: cell.row, row: cell.row, col: cell.col, cell: { x0: cell.x0, y0: cell.y0, x1: cell.x1, y1: cell.y1 },
      clipX0: cell.x0, clipX1: cell.x1, clipY0: cell.y0, clipY1: cell.y1 };
    for (const c of keep) {
      g.x0 = Math.min(g.x0, c.x0); g.y0 = Math.min(g.y0, c.y0); g.x1 = Math.max(g.x1, c.x1); g.y1 = Math.max(g.y1, c.y1);
      g.area += c.area; g.members.push(c.id);
    }
    g.x0 = Math.max(g.x0, cell.x0); g.x1 = Math.min(g.x1, cell.x1); g.y0 = Math.max(g.y0, cell.y0); g.y1 = Math.min(g.y1, cell.y1);
    glyphs.push(g);
  }
  glyphs.sort((a, b) => a.row - b.row || a.col - b.col);
  // the printed labels that were left out (used to read the letter names)
  const isDropped = new Uint8Array(comps.length);
  for (const id of dropped) isDropped[id] = 1;
  const labelMask = new Uint8Array(W * H);
  for (let i = 0; i < labels.length; i++) if (labels[i] >= 0 && isDropped[labels[i]]) labelMask[i] = 1;
  return { labels, comps, glyphs, mask: m, labelMask };
}

// Put glyphs in reading order using the grid: row by row, then left to right.
export function orderByGrid(grid, glyphs) {
  const rowOf = (g) => {
    const c = cellAt(grid, (g.x0 + g.x1) / 2, (g.y0 + g.y1) / 2);
    if (c) return [c.row, c.col];
    // outside every cell: nearest row band
    let best = 0, bd = Infinity;
    grid.rows.forEach((L, i) => { if (i + 1 < grid.rows.length) { const cy = (L.pos + grid.rows[i + 1].pos) / 2; const d = Math.abs(cy - (g.y0 + g.y1) / 2); if (d < bd) { bd = d; best = i; } } });
    return [best, 1e6];
  };
  return glyphs.map((g) => { const [r, c] = rowOf(g); return { g, r, c }; })
    .sort((a, b) => a.r - b.r || a.c - b.c || a.g.x0 - b.g.x0)
    .map(({ g, r }) => ({ ...g, line: r }));
}
