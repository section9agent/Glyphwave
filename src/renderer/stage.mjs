// Image stage: shows a picture, lets you zoom/pan, drag a box around the text, and shows the
// letters that were found as numbered boxes you can click.
export class Stage {
  constructor(host, { checker = false } = {}) {
    this.host = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'stage-canvas';
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.work = document.createElement('canvas'); // the (rotated) picture at full resolution
    this.overlayImage = null; // optional canvas drawn instead of the picture (e.g. background removed)
    this.checker = checker;
    this.angle = 0;
    this.zoom = 1; this.panX = 0; this.panY = 0;
    this.sel = null; // {x,y,w,h} in work pixels
    this.glyphs = []; // boxes in selection coordinates
    this.selected = new Set();
    this.splitMode = false;
    this.pickMode = null; // callback for colour picking
    this.boxDrawMode = false; // next drags draw new letter boxes instead of choosing the area
    this.onSelection = null; this.onGlyphClick = null; this.onSplit = null; this.onPick = null;
    this.onBoxEdit = null; this.onBoxDraw = null; this.onBoxDrawEnd = null;
    this._bind();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  setImage(img) {
    this.img = img;
    this.angle = 0;
    this._renderWork();
    this.sel = { x: 0, y: 0, w: this.work.width, h: this.work.height };
    this.glyphs = []; this.selected.clear(); this.overlayImage = null;
    this.fit();
    this.onSelection && this.onSelection(this.sel);
  }

  setAngle(deg) {
    if (!this.img) return;
    this.angle = deg;
    this._renderWork();
    this.sel = { x: 0, y: 0, w: this.work.width, h: this.work.height };
    this.glyphs = []; this.selected.clear(); this.overlayImage = null;
    this.draw();
    this.onSelection && this.onSelection(this.sel);
  }

  _renderWork() {
    const img = this.img;
    const a = (this.angle * Math.PI) / 180;
    const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    const W = Math.ceil(Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)));
    const H = Math.ceil(Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)));
    this.work.width = W; this.work.height = H;
    const c = this.work.getContext('2d', { willReadFrequently: true });
    c.clearRect(0, 0, W, H);
    if (this.angle) {
      // fill the new corners with the picture's edge colour so they don't look like ink
      c.fillStyle = this._edgeColour(img, w, h);
      c.fillRect(0, 0, W, H);
    }
    c.save();
    c.translate(W / 2, H / 2); c.rotate(a); c.drawImage(img, -w / 2, -h / 2);
    c.restore();
  }

  _edgeColour(img, w, h) {
    const t = document.createElement('canvas'); t.width = w; t.height = h;
    const c = t.getContext('2d'); c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, w, 1).data;
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; n++; }
    return `rgba(${r / n | 0},${g / n | 0},${b / n | 0},${a / n / 255})`;
  }

  regionImageData() {
    if (!this.img || !this.sel) return null;
    const s = this.sel;
    return this.work.getContext('2d', { willReadFrequently: true }).getImageData(Math.round(s.x), Math.round(s.y), Math.max(1, Math.round(s.w)), Math.max(1, Math.round(s.h)));
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, r.width * dpr); this.canvas.height = Math.max(1, r.height * dpr);
    this.canvas.style.width = r.width + 'px'; this.canvas.style.height = r.height + 'px';
    this.dpr = dpr;
    this.draw();
  }

  fit() {
    if (!this.img) return;
    const cw = this.canvas.width / this.dpr, ch = this.canvas.height / this.dpr;
    this.zoom = Math.min((cw - 40) / this.work.width, (ch - 40) / this.work.height, 4);
    this.panX = (cw - this.work.width * this.zoom) / 2;
    this.panY = (ch - this.work.height * this.zoom) / 2;
    this.draw();
  }

  toWork(ev) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (ev.clientX - r.left - this.panX) / this.zoom, y: (ev.clientY - r.top - this.panY) / this.zoom };
  }

  _bind() {
    const cv = this.canvas;
    let drag = null;
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const f = Math.exp(-e.deltaY * 0.0015);
      const nz = Math.min(40, Math.max(0.05, this.zoom * f));
      this.panX = mx - ((mx - this.panX) * nz) / this.zoom;
      this.panY = my - ((my - this.panY) * nz) / this.zoom;
      this.zoom = nz;
      this.draw();
    }, { passive: false });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('mousedown', (e) => {
      if (!this.img) return;
      const p = this.toWork(e);
      if (e.button === 1 || e.button === 2 || e.altKey || this.spaceDown) {
        drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, px: this.panX, py: this.panY };
      } else if (this.boxDrawMode && !this.splitMode && !this.pickMode) {
        drag = { mode: 'newbox', x0: p.x, y0: p.y, moved: false };
      } else if (!this.splitMode && !this.pickMode && (this._grab = this._handleAt(p))) {
        const g = this.glyphs[this._grab.i];
        drag = { mode: 'box', ...this._grab, x0: p.x, y0: p.y, moved: false, start: { ...this.boxOf(g) }, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
      } else {
        drag = { mode: 'sel', x0: p.x, y0: p.y, moved: false, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
      }
    });
    cv.addEventListener('mousemove', (e) => {
      if (drag || !this.img) return;
      if (this.boxDrawMode || this.splitMode || this.pickMode) return;
      const h = this._handleAt(this.toWork(e));
      const cur = !h ? '' : h.move ? 'move' : (h.l && h.t) || (h.r && h.b) ? 'nwse-resize' : (h.r && h.t) || (h.l && h.b) ? 'nesw-resize' : (h.l || h.r) ? 'ew-resize' : 'ns-resize';
      cv.style.cursor = cur;
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      if (drag.mode === 'box') {
        const p = this.toWork(e);
        const dx = p.x - drag.x0, dy = p.y - drag.y0;
        if (!drag.moved && Math.hypot(dx, dy) * this.zoom < 4) return;
        drag.moved = true;
        const b = { ...drag.start };
        if (drag.move) { b.x0 += dx; b.x1 += dx; b.y0 += dy; b.y1 += dy; }
        else {
          if (drag.l) b.x0 = Math.min(b.x1 - 2, b.x0 + dx); if (drag.r) b.x1 = Math.max(b.x0 + 2, b.x1 + dx);
          if (drag.t) b.y0 = Math.min(b.y1 - 2, b.y0 + dy); if (drag.b) b.y1 = Math.max(b.y0 + 2, b.y1 + dy);
        }
        this.liveBox = { i: drag.i, box: this._clampBox(b) };
        this.draw();
        return;
      }
      if (drag.mode === 'newbox') {
        const p = this.toWork(e);
        if (Math.abs(p.x - drag.x0) * this.zoom > 3 || Math.abs(p.y - drag.y0) * this.zoom > 3) drag.moved = true;
        if (drag.moved) {
          const x0 = Math.min(drag.x0, p.x), y0 = Math.min(drag.y0, p.y), x1 = Math.max(drag.x0, p.x), y1 = Math.max(drag.y0, p.y);
          this.dragRect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, newBox: true };
          this.draw();
        }
        return;
      }
      if (drag.mode === 'pan') {
        this.panX = drag.px + (e.clientX - drag.sx); this.panY = drag.py + (e.clientY - drag.sy); this.draw();
      } else {
        const p = this.toWork(e);
        if (Math.abs(p.x - drag.x0) * this.zoom > 4 || Math.abs(p.y - drag.y0) * this.zoom > 4) drag.moved = true;
        if (drag.moved && !this.splitMode && !this.pickMode) {
          const x0 = Math.max(0, Math.min(drag.x0, p.x)), y0 = Math.max(0, Math.min(drag.y0, p.y));
          const x1 = Math.min(this.work.width, Math.max(drag.x0, p.x)), y1 = Math.min(this.work.height, Math.max(drag.y0, p.y));
          this.dragRect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
          this.draw();
        }
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (!drag) return;
      const d = drag; drag = null;
      if (d.mode === 'box') {
        const live = this.liveBox; this.liveBox = null;
        if (d.moved && live) { this.onBoxEdit && this.onBoxEdit(d.i, live.box); this.draw(); return; }
        this.onGlyphClick && this.onGlyphClick(d.i, { shift: d.shift || d.ctrl });
        this.draw();
        return;
      }
      if (d.mode === 'newbox') {
        const r = this.dragRect; this.dragRect = null;
        if (d.moved && r && r.w * this.zoom > 3 && r.h * this.zoom > 3) {
          const b = this._clampBox({ x0: r.x - this.sel.x, y0: r.y - this.sel.y, x1: r.x + r.w - this.sel.x, y1: r.y + r.h - this.sel.y });
          if (b.x1 - b.x0 >= 2 && b.y1 - b.y0 >= 2) this.onBoxDraw && this.onBoxDraw(b);
        }
        this.draw();
        return;
      }
      if (d.mode !== 'sel') return;
      const p = this.toWork(e);
      if (this.pickMode) { const cb = this.pickMode; this.pickMode = null; this.canvas.style.cursor = ''; cb(this.colourAt(p.x, p.y)); return; }
      if (this.splitMode) {
        this.splitMode = false; this.canvas.style.cursor = '';
        this.onSplit && this.onSplit(p.x - this.sel.x);
        return;
      }
      if (d.moved && this.dragRect && this.dragRect.w > 3 && this.dragRect.h > 3) {
        this.sel = this.dragRect; this.dragRect = null;
        this.glyphs = []; this.selected.clear();
        this.draw();
        this.onSelection && this.onSelection(this.sel);
        return;
      }
      this.dragRect = null;
      // click: did it land on a letter box?
      const lx = p.x - this.sel.x, ly = p.y - this.sel.y;
      const hit = this.glyphs.findIndex((g) => { const b = this.boxOf(g); return lx >= b.x0 - 1 && lx <= b.x1 + 1 && ly >= b.y0 - 1 && ly <= b.y1 + 1; });
      this.onGlyphClick && this.onGlyphClick(hit, { shift: d.shift || d.ctrl });
      this.draw();
    });
    window.addEventListener('keydown', (e) => { if (e.code === 'Space' && e.target === document.body) { this.spaceDown = true; e.preventDefault(); } });
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') this.spaceDown = false; });
    cv.addEventListener('dblclick', () => {
      if (!this.img) return;
      this.sel = { x: 0, y: 0, w: this.work.width, h: this.work.height };
      this.glyphs = []; this.selected.clear(); this.draw();
      this.onSelection && this.onSelection(this.sel);
    });
  }

  // The box shown for a letter: the one you drew or adjusted, else the tight box around its ink.
  boxOf(g) { return g.box || g; }

  _clampBox(b) {
    const W = this.sel.w, H = this.sel.h;
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    let x0 = Math.round(b.x0), y0 = Math.round(b.y0);
    let x1 = Math.round(b.x1), y1 = Math.round(b.y1);
    if (x0 < 0) { x1 -= x0; x0 = 0; } if (y0 < 0) { y1 -= y0; y0 = 0; }
    if (x1 > W) { x0 = Math.max(0, x0 - (x1 - W)); x1 = W; } if (y1 > H) { y0 = Math.max(0, y0 - (y1 - H)); y1 = H; }
    return w > 0 && h > 0 ? { x0, y0, x1, y1 } : b;
  }

  // Grab handles of the selected letter boxes: edges and corners resize, the inside moves.
  _handleAt(p) {
    if (!this.sel || !this.selected || !this.selected.size) return null;
    const lx = p.x - this.sel.x, ly = p.y - this.sel.y, tol = 7 / this.zoom;
    for (const i of this.selected) {
      const g = this.glyphs[i]; if (!g) continue;
      const b = this.boxOf(g);
      if (lx < b.x0 - tol || lx > b.x1 + tol || ly < b.y0 - tol || ly > b.y1 + tol) continue;
      const h = { i, l: Math.abs(lx - b.x0) <= tol, r: Math.abs(lx - b.x1) <= tol, t: Math.abs(ly - b.y0) <= tol, b: Math.abs(ly - b.y1) <= tol };
      if (h.l && h.r) { h.l = lx < (b.x0 + b.x1) / 2; h.r = !h.l; }
      if (h.t && h.b) { h.t = ly < (b.y0 + b.y1) / 2; h.b = !h.t; }
      if (h.l || h.r || h.t || h.b) return h;
      if (lx > b.x0 && lx < b.x1 && ly > b.y0 && ly < b.y1) return { i, move: true };
    }
    return null;
  }

  startBoxDraw(on = true) {
    this.boxDrawMode = on;
    this.canvas.style.cursor = on ? 'crosshair' : '';
    this.draw();
  }

  colourAt(x, y) {
    const d = this.work.getContext('2d', { willReadFrequently: true }).getImageData(Math.max(0, Math.min(this.work.width - 1, x | 0)), Math.max(0, Math.min(this.work.height - 1, y | 0)), 1, 1).data;
    return [d[0], d[1], d[2]];
  }

  startSplit() { this.splitMode = true; this.canvas.style.cursor = 'col-resize'; }
  startPick(cb) { this.pickMode = cb; this.canvas.style.cursor = 'crosshair'; }

  draw() {
    const c = this.ctx, dpr = this.dpr || 1;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.img) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.save();
    c.translate(this.panX, this.panY); c.scale(this.zoom, this.zoom);
    c.imageSmoothingEnabled = this.zoom < 2;
    if (this.checker) {
      c.save();
      c.fillStyle = checkerPattern(c);
      c.fillRect(0, 0, this.work.width, this.work.height);
      c.restore();
    }
    if (this.overlayImage) {
      // draw everything dimmed, and the processed selection on top
      c.globalAlpha = 0.25; c.drawImage(this.work, 0, 0); c.globalAlpha = 1;
      if (this.checker) { c.fillStyle = checkerPattern(c); c.fillRect(this.sel.x, this.sel.y, this.sel.w, this.sel.h); }
      c.drawImage(this.overlayImage, this.sel.x, this.sel.y);
    } else c.drawImage(this.work, 0, 0);
    const lw = 1 / this.zoom;
    // dim outside selection
    if (this.sel && (this.sel.w < this.work.width || this.sel.h < this.work.height)) {
      c.fillStyle = 'rgba(8,6,24,0.55)';
      c.beginPath();
      c.rect(0, 0, this.work.width, this.work.height);
      c.rect(this.sel.x + this.sel.w, this.sel.y, -this.sel.w, this.sel.h);
      c.fill('evenodd');
    }
    if (this.sel) {
      c.strokeStyle = '#38e1ff'; c.lineWidth = 2 * lw; c.setLineDash([6 * lw, 4 * lw]);
      c.strokeRect(this.sel.x, this.sel.y, this.sel.w, this.sel.h);
      c.setLineDash([]);
    }
    if (this.dragRect) {
      c.strokeStyle = this.dragRect.newBox ? '#ffd166' : '#ff4fd8'; c.lineWidth = 2 * lw;
      c.strokeRect(this.dragRect.x, this.dragRect.y, this.dragRect.w, this.dragRect.h);
    }
    // letter boxes
    c.font = `${Math.max(9, 12 * lw)}px "Space Grotesk", sans-serif`;
    this.glyphs.forEach((g, i) => {
      const b = this.liveBox && this.liveBox.i === i ? this.liveBox.box : this.boxOf(g);
      const x = this.sel.x + b.x0, y = this.sel.y + b.y0, w = b.x1 - b.x0, h = b.y1 - b.y0;
      const on = this.selected.has(i);
      c.strokeStyle = on ? '#ff4fd8' : g.ch ? 'rgba(56,225,255,0.95)' : 'rgba(255,200,80,0.95)';
      c.lineWidth = (on ? 2.5 : 1.5) * lw;
      if (g.box) c.setLineDash([5 * lw, 3 * lw]);
      c.strokeRect(x - 0.5, y - 0.5, w + 1, h + 1);
      c.setLineDash([]);
      if (on && this.selected.size === 1) {
        // grab handles
        const hs = 6 * lw;
        c.fillStyle = '#ff4fd8';
        for (const [hx, hy] of [[x, y], [x + w / 2, y], [x + w, y], [x, y + h / 2], [x + w, y + h / 2], [x, y + h], [x + w / 2, y + h], [x + w, y + h]]) {
          c.fillRect(hx - hs / 2 - 0.5, hy - hs / 2 - 0.5, hs, hs);
        }
      }
      const tag = g.ch ? g.ch : String(i + 1);
      const fs = Math.max(10, 13 * lw);
      c.font = `600 ${fs}px "Space Grotesk", sans-serif`;
      const tw = c.measureText(tag).width + 6 * lw;
      c.fillStyle = on ? '#ff4fd8' : g.ch ? '#0e7490' : '#a16207';
      c.fillRect(x - 0.5, y - fs - 4 * lw, tw, fs + 3 * lw);
      c.fillStyle = '#fff';
      c.fillText(tag, x + 2.5 * lw, y - 3.5 * lw);
    });
    c.restore();
  }
}

let _pattern = null;
function checkerPattern(ctx) {
  if (_pattern) return _pattern;
  const t = document.createElement('canvas'); t.width = 16; t.height = 16;
  const c = t.getContext('2d');
  c.fillStyle = '#2a2546'; c.fillRect(0, 0, 16, 16);
  c.fillStyle = '#3a3460'; c.fillRect(0, 0, 8, 8); c.fillRect(8, 8, 8, 8);
  _pattern = ctx.createPattern(t, 'repeat');
  return _pattern;
}
