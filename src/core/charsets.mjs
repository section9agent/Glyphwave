// Character groups used for metrics and matching.
export const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const LOWER = 'abcdefghijklmnopqrstuvwxyz';
export const DIGITS = '0123456789';
export const PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
export const ASCII_PRINTABLE = (() => { let s = ''; for (let c = 33; c <= 126; c++) s += String.fromCharCode(c); return s; })();

// Characters we store signatures for in the font index.
export const SIG_CHARS = UPPER + LOWER + DIGITS + '&?!@#$%';

// Sits on the baseline with no descender (good for finding the baseline).
export const BASELINE_CHARS = new Set((UPPER.replace(/[JQ]/g, '') + 'abcdefhiklmnorstuvwxz' + DIGITS).split(''));
export const DESCENDERS = new Set('gjpqy'.split(''));
export const X_HEIGHT_CHARS = new Set('acemnorsuvwxz'.split(''));
export const ASCENDERS = new Set('bdfhklt'.split(''));
export const CAP_CHARS = new Set('ABDEFHIKLMNPRTUVWXYZ'.split('')); // flat tops
export const ROUND_CAPS = new Set('CGOQS'.split(''));

export function charClass(ch) {
  if (UPPER.includes(ch)) return 'upper';
  if (LOWER.includes(ch)) return 'lower';
  if (DIGITS.includes(ch)) return 'digit';
  return 'other';
}

// Pairs of letters that are mirror images or rotations of each other in many typefaces.
// Used optionally to make missing letters from the person's own drawn letters.
export const DERIVE_RULES = [
  { from: 'b', to: 'd', op: 'flipX' }, { from: 'd', to: 'b', op: 'flipX' },
  { from: 'p', to: 'q', op: 'flipX' }, { from: 'q', to: 'p', op: 'flipX' },
  { from: 'n', to: 'u', op: 'rot180' }, { from: 'u', to: 'n', op: 'rot180' },
  { from: 'M', to: 'W', op: 'flipY' }, { from: 'W', to: 'M', op: 'flipY' },
];
