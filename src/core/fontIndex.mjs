// Glyphwave core: read font files and build matching signatures for them.
import * as opentypeNS from 'opentype.js';
import { rasterGlyph } from './pathRaster.mjs';
import { makeSignature } from './signature.mjs';
import { SIG_CHARS } from './charsets.mjs';

const opentype = opentypeNS.default || opentypeNS;

// Parse a font file (TTF/OTF, or one face of a TTC collection). Returns opentype Font or throws.
export function parseFontBuffer(buf, faceIndex = 0) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const tag = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (tag === 'ttcf') {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const numFonts = dv.getUint32(8);
    if (faceIndex >= numFonts) throw new Error('face index out of range');
    const off = dv.getUint32(12 + 4 * faceIndex);
    const numTables = dv.getUint16(off + 4);
    const dirLen = 12 + 16 * numTables;
    const copy = new Uint8Array(u8.length);
    copy.set(u8);
    copy.set(u8.subarray(off, off + dirLen), 0);
    return opentype.parse(copy.buffer);
  }
  return opentype.parse(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
}

export function ttcFaceCount(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const tag = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (tag !== 'ttcf') return 1;
  return new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(8);
}

function nameOf(font, key) {
  const n = font.names || {};
  const rec = n[key] || (n.windows && n.windows[key]) || (n.macintosh && n.macintosh[key]) || (n.unicode && n.unicode[key]);
  if (!rec) return '';
  return rec.en || Object.values(rec)[0] || '';
}

export function fontNames(font) {
  const family = nameOf(font, 'preferredFamily') || nameOf(font, 'typographicFamily') || nameOf(font, 'fontFamily');
  const sub = nameOf(font, 'preferredSubfamily') || nameOf(font, 'typographicSubfamily') || nameOf(font, 'fontSubfamily');
  const full = nameOf(font, 'fullName') || `${family} ${sub}`.trim();
  return { family, subfamily: sub, fullName: full, postScriptName: nameOf(font, 'postScriptName') };
}

function measureHeight(font, chars, top = true) {
  for (const ch of chars) {
    const g = font.charToGlyph(ch);
    if (g && g.index > 0) {
      const bb = g.getBoundingBox();
      if (bb && isFinite(bb.y2) && bb.y2 > 0) return top ? bb.y2 : bb.y1;
    }
  }
  return 0;
}

// Build an index entry for a parsed font. Signatures are rendered from the outlines.
export function buildEntry(font, meta = {}) {
  const upm = font.unitsPerEm || 1000;
  const os2 = font.tables.os2 || {};
  const capHeight = os2.sCapHeight || measureHeight(font, 'HIE');
  const xHeight = os2.sxHeight || measureHeight(font, 'xzv');
  const pxPerUnit = 96 / upm;
  const chars = {};
  let count = 0;
  for (const ch of SIG_CHARS) {
    const g = font.charToGlyph(ch);
    if (!g || g.index === 0) continue;
    // fonts without lowercase sometimes map it to the same glyph as uppercase; still useful
    let r;
    try { r = rasterGlyph(g, pxPerUnit, 1); } catch { r = null; }
    if (!r) continue;
    const bb = g.getBoundingBox();
    chars[ch] = {
      sig: makeSignature(r),
      bbox: [bb.x1, bb.y1, bb.x2, bb.y2],
      adv: g.advanceWidth || 0,
      gi: g.index,
    };
    count++;
  }
  const names = fontNames(font);
  return {
    ...meta,
    ...names,
    upm, capHeight, xHeight,
    ascender: font.ascender, descender: font.descender,
    italicAngle: (font.tables.post && font.tables.post.italicAngle) || 0,
    weight: os2.usWeightClass || 400,
    charCount: count,
    chars,
  };
}
