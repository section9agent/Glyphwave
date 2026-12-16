// Glyphwave core: rasterize vector outlines (opentype.js style path commands) without a canvas.
// Commands: {type:'M'|'L'|'Q'|'C'|'Z', x, y, x1, y1, x2, y2}. Coordinates are y-down pixels.

export function flatten(commands, tol = 0.25) {
  const polys = [];
  let cur = null, px = 0, py = 0, sx = 0, sy = 0;
  const push = (x, y) => { cur.push(x, y); px = x; py = y; };
  for (const c of commands) {
    switch (c.type) {
      case 'M':
        if (cur && cur.length >= 6) polys.push(cur);
        cur = []; push(c.x, c.y); sx = c.x; sy = c.y; break;
      case 'L': if (!cur) { cur = []; push(px, py); } push(c.x, c.y); break;
      case 'Q': {
        if (!cur) { cur = []; push(px, py); }
        const d = Math.hypot(c.x1 - px, c.y1 - py) + Math.hypot(c.x - c.x1, c.y - c.y1);
        const n = Math.max(2, Math.min(64, Math.ceil(Math.sqrt(d / tol))));
        const x0 = px, y0 = py;
        for (let i = 1; i <= n; i++) {
          const t = i / n, mt = 1 - t;
          push(mt * mt * x0 + 2 * mt * t * c.x1 + t * t * c.x, mt * mt * y0 + 2 * mt * t * c.y1 + t * t * c.y);
        }
        break;
      }
      case 'C': {
        if (!cur) { cur = []; push(px, py); }
        const d = Math.hypot(c.x1 - px, c.y1 - py) + Math.hypot(c.x2 - c.x1, c.y2 - c.y1) + Math.hypot(c.x - c.x2, c.y - c.y2);
        const n = Math.max(2, Math.min(96, Math.ceil(Math.sqrt(d / tol) * 1.2)));
        const x0 = px, y0 = py;
        for (let i = 1; i <= n; i++) {
          const t = i / n, mt = 1 - t;
          push(mt * mt * mt * x0 + 3 * mt * mt * t * c.x1 + 3 * mt * t * t * c.x2 + t * t * t * c.x,
               mt * mt * mt * y0 + 3 * mt * mt * t * c.y1 + 3 * mt * t * t * c.y2 + t * t * t * c.y);
        }
        break;
      }
      case 'Z':
        if (cur && cur.length >= 6) polys.push(cur);
        cur = null; px = sx; py = sy; break;
    }
  }
  if (cur && cur.length >= 6) polys.push(cur);
  return polys;
}

export function polysBounds(polys) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of polys) for (let i = 0; i < p.length; i += 2) {
    if (p[i] < x0) x0 = p[i]; if (p[i] > x1) x1 = p[i];
    if (p[i + 1] < y0) y0 = p[i + 1]; if (p[i + 1] > y1) y1 = p[i + 1];
  }
  return { x0, y0, x1, y1 };
}

// Fill polygons (nonzero rule) into a width x height coverage image (Float32 0..1),
// with `ss` x `ss` supersampling. transform: (x,y) -> [X,Y] applied to points first.
export function fillPolys(polys, width, height, { ss = 4, transform = null, out = null } = {}) {
  const W = width * ss, H = height * ss;
  const edges = [];
  for (const p of polys) {
    const n = p.length / 2;
    for (let i = 0; i < n; i++) {
      let ax = p[2 * i], ay = p[2 * i + 1];
      let bx = p[(2 * ((i + 1) % n))], by = p[(2 * ((i + 1) % n)) + 1];
      if (transform) { [ax, ay] = transform(ax, ay); [bx, by] = transform(bx, by); }
      ax *= ss; ay *= ss; bx *= ss; by *= ss;
      if (ay === by) continue;
      const dir = ay < by ? 1 : -1;
      const [x0, y0, x1, y1] = ay < by ? [ax, ay, bx, by] : [bx, by, ax, ay];
      edges.push({ x0, y0, x1, y1, dir, k: (x1 - x0) / (y1 - y0) });
    }
  }
  edges.sort((a, b) => a.y0 - b.y0);
  const cov = out || new Float32Array(width * height);
  const inc = 1 / (ss * ss);
  const active = [];
  let ei = 0;
  const xs = [];
  for (let sy = 0; sy < H; sy++) {
    const yc = sy + 0.5;
    while (ei < edges.length && edges[ei].y0 <= yc) active.push(edges[ei++]);
    for (let a = active.length - 1; a >= 0; a--) if (active[a].y1 <= yc) active.splice(a, 1);
    if (!active.length) continue;
    xs.length = 0;
    for (const e of active) if (e.y0 <= yc && e.y1 > yc) xs.push([e.x0 + (yc - e.y0) * e.k, e.dir]);
    xs.sort((a, b) => a[0] - b[0]);
    let wind = 0;
    const row = Math.floor(sy / ss) * width;
    for (let i = 0; i < xs.length - 1; i++) {
      wind += xs[i][1];
      if (wind === 0) continue;
      let xa = Math.ceil(xs[i][0] - 0.5), xb = Math.ceil(xs[i + 1][0] - 0.5);
      if (xa < 0) xa = 0; if (xb > W) xb = W;
      for (let x = xa; x < xb; x++) cov[row + ((x / ss) | 0)] += inc;
    }
  }
  for (let i = 0; i < cov.length; i++) if (cov[i] > 1) cov[i] = 1;
  return cov;
}

// Render an opentype.js glyph into a Gray image fitted to its bounding box at `pxPerUnit`.
// Returns { width, height, data, bbox } where bbox is in font units (y-up).
export function rasterGlyph(glyph, pxPerUnit, pad = 1) {
  const cmds = glyphCommands(glyph);
  const polys = flatten(cmds.map((c) => scaleCmd(c, pxPerUnit, -pxPerUnit)), 0.2);
  if (!polys.length) return null;
  const b = polysBounds(polys);
  const w = Math.max(1, Math.ceil(b.x1 - b.x0) + 2 * pad), h = Math.max(1, Math.ceil(b.y1 - b.y0) + 2 * pad);
  const ox = Math.floor(b.x0) - pad, oy = Math.floor(b.y0) - pad;
  const data = fillPolys(polys, w, h, { transform: (x, y) => [x - ox, y - oy] });
  return { width: w, height: h, data, ox, oy };
}

// Raw outline commands of an opentype.js glyph in font units (y-up).
export function glyphCommands(glyph) {
  const p = glyph.path;
  if (!p) return [];
  const cmds = typeof p === 'function' ? p().commands : p.commands;
  return cmds || [];
}

export function scaleCmd(c, sx, sy, tx = 0, ty = 0) {
  const o = { type: c.type };
  if (c.x != null) { o.x = c.x * sx + tx; o.y = c.y * sy + ty; }
  if (c.x1 != null) { o.x1 = c.x1 * sx + tx; o.y1 = c.y1 * sy + ty; }
  if (c.x2 != null) { o.x2 = c.x2 * sx + tx; o.y2 = c.y2 * sy + ty; }
  return o;
}

export function transformCmds(cmds, fn) {
  return cmds.map((c) => {
    const o = { type: c.type };
    if (c.x != null) [o.x, o.y] = fn(c.x, c.y);
    if (c.x1 != null) [o.x1, o.y1] = fn(c.x1, c.y1);
    if (c.x2 != null) [o.x2, o.y2] = fn(c.x2, c.y2);
    return o;
  });
}
