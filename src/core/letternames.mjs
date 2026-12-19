// Working out which letter a picture is from its file name, e.g. "A.png", "a_lower.png",
// "uppercase-B.png", "0041.png", "U+0021.png", "exclamation.png", "MyFont_question-mark.png".

const WORDS = {
  space: ' ',
  exclam: '!', exclamation: '!', exclamationmark: '!', exclamationpoint: '!', bang: '!',
  quotedbl: '"', doublequote: '"', doublequotes: '"', quotes: '"', quotationmark: '"', dquote: '"',
  numbersign: '#', hash: '#', hashtag: '#', pound: '#', octothorpe: '#', number: '#',
  dollar: '$', dollarsign: '$', percent: '%', percentsign: '%',
  ampersand: '&', and: '&', amp: '&',
  quotesingle: "'", apostrophe: "'", singlequote: "'", squote: "'", quote: "'",
  parenleft: '(', leftparen: '(', lparen: '(', openparen: '(', parenopen: '(', leftparenthesis: '(', openingparenthesis: '(', openparenthesis: '(',
  parenright: ')', rightparen: ')', rparen: ')', closeparen: ')', parenclose: ')', rightparenthesis: ')', closingparenthesis: ')', closeparenthesis: ')',
  asterisk: '*', star: '*', plus: '+', plussign: '+',
  comma: ',', hyphen: '-', minus: '-', dash: '-', hyphenminus: '-', minussign: '-',
  period: '.', dot: '.', fullstop: '.', point: '.',
  slash: '/', forwardslash: '/', solidus: '/', fslash: '/',
  colon: ':', semicolon: ';',
  less: '<', lessthan: '<', lt: '<', equal: '=', equals: '=', equalsign: '=', equalssign: '=',
  greater: '>', greaterthan: '>', gt: '>',
  question: '?', questionmark: '?', qmark: '?', query: '?',
  at: '@', atsign: '@', commercialat: '@',
  bracketleft: '[', leftbracket: '[', lbracket: '[', opensquare: '[', leftsquarebracket: '[', opensquarebracket: '[', squarebracketleft: '[',
  backslash: '\\', reverseslash: '\\', bslash: '\\',
  bracketright: ']', rightbracket: ']', rbracket: ']', closesquare: ']', rightsquarebracket: ']', closesquarebracket: ']', squarebracketright: ']',
  asciicircum: '^', caret: '^', circumflex: '^', hat: '^',
  underscore: '_', underline: '_', lowline: '_',
  grave: '`', backtick: '`', backquote: '`', graveaccent: '`',
  braceleft: '{', leftbrace: '{', lbrace: '{', opencurly: '{', leftcurlybracket: '{', curlyleft: '{', opencurlybracket: '{',
  bar: '|', pipe: '|', verticalbar: '|', verticalline: '|',
  braceright: '}', rightbrace: '}', rbrace: '}', closecurly: '}', rightcurlybracket: '}', curlyright: '}', closecurlybracket: '}',
  asciitilde: '~', tilde: '~',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  copyright: '©', registered: '®', trademark: '™', degree: '°', euro: '€', sterling: '£', yen: '¥', cent: '¢',
  section: '§', paragraph: '¶', bullet: '•', ellipsis: '…', endash: '–', emdash: '—',
  quoteleft: '‘', quoteright: '’', quotedblleft: '“', quotedblright: '”', exclamdown: '¡', questiondown: '¿',
  multiply: '×', divide: '÷', plusminus: '±', guillemotleft: '«', guillemotright: '»',
};
const UPPER = new Set(['upper', 'uppercase', 'up', 'uc', 'cap', 'caps', 'capital', 'big', 'majuscule']);
const LOWER = new Set(['lower', 'lowercase', 'low', 'lc', 'small', 'minuscule', 'mini']);
// words that say nothing about which letter it is
const NOISE = new Set(['letter', 'letters', 'glyph', 'glyphs', 'char', 'character', 'chr', 'img', 'image', 'pic', 'picture', 'sprite', 'font', 'alpha', 'alphabet', 'symbol', 'sign', 'mark', 'final', 'copy', 'png', 'jpg', 'jpeg', 'webp', 'new', 'export', 'file']);

const fromCode = (n) => (n >= 32 && n <= 0x10ffff && !(n >= 0x7f && n < 0xa0) && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : null);
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

// One token on its own. Returns { ch, sure } or null.
function tokenChar(t) {
  if (!t) return null;
  if ([...t].length === 1) return { ch: t, sure: true };
  let m;
  if ((m = t.match(/^(?:u\+?|uni|0x|x|&#x|\\u)([0-9a-f]{2,6});?$/i))) { const c = fromCode(parseInt(m[1], 16)); return c ? { ch: c, sure: true } : null; }
  if ((m = t.match(/^(?:ascii|code|dec|chr|char|cp|&#)(\d{2,7});?$/i))) { const c = fromCode(parseInt(m[1], 10)); return c ? { ch: c, sure: true } : null; }
  if (/^[0-9a-f]{4}$/i.test(t) && /[a-f]/i.test(t) || /^00[0-9a-f]{2}$/i.test(t)) { const c = fromCode(parseInt(t, 16)); return c ? { ch: c, sure: true } : null; }
  const w = WORDS[squash(t)];
  if (w) return { ch: w, sure: true };
  return null;
}

// Which letter does this file name (without folders) stand for? Returns { ch, sure } or { ch: null }.
export function letterFromFileName(fileName) {
  let base = String(fileName).replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '').trim();
  base = base.replace(/@\d+x$/i, '').replace(/\s*\(\d+\)$/, '').replace(/\s+copy(\s+\d+)?$/i, '').trim();
  if (!base) return { ch: null };
  // the whole name first
  const whole = tokenChar(base);
  if (whole) return whole;
  const wholeWord = WORDS[squash(base)];
  if (wholeWord) return { ch: wholeWord, sure: true };
  // split into words: separators and camelCase (MyFontA -> My Font A is too risky, so only separators and case changes from lower to upper)
  const tokens = base.split(/[\s_\-.,+()[\]{}]+/).filter(Boolean)
    .flatMap((t) => (/^[a-z]+[A-Z]$/.test(t) ? [t.slice(0, -1), t.slice(-1)] : [t]));
  // a run of words that together make a known word ("question mark", "left_paren")
  for (let n = Math.min(4, tokens.length); n >= 2; n--) {
    for (let i = tokens.length - n; i >= 0; i--) {
      const w = WORDS[squash(tokens.slice(i, i + n).join(''))];
      if (w) return { ch: w, sure: true };
    }
  }
  const lower = tokens.map((t) => t.toLowerCase());
  const wantUpper = lower.some((t) => UPPER.has(t));
  const wantLower = lower.some((t) => LOWER.has(t));
  // single-letter tokens, last one first (names usually end with the letter: "set1_A")
  const caseWords = new Set([...UPPER, ...LOWER]);
  const singles = tokens.filter((t) => [...t].length === 1);
  const letters = singles.filter((t) => !/^\d$/.test(t));
  const pick = letters.length ? letters[letters.length - 1] : null;
  if (pick) {
    if (/[a-z]/i.test(pick) && (wantUpper || wantLower)) return { ch: wantUpper ? pick.toUpperCase() : pick.toLowerCase(), sure: true };
    const others = tokens.filter((t) => t !== pick && !NOISE.has(t.toLowerCase()) && !/^\d+$/.test(t) && !caseWords.has(t.toLowerCase()));
    return { ch: pick, sure: letters.length === 1 && others.length <= 1 };
  }
  // tokens that are codes or names on their own
  for (let i = tokens.length - 1; i >= 0; i--) {
    const r = tokenChar(tokens[i]);
    if (r && [...r.ch].length === 1 && !/^\d$/.test(r.ch)) return { ch: r.ch, sure: tokens.length <= 2 };
  }
  // a lone digit token ("digit_7", "num-3")
  const digits = tokens.filter((t) => /^\d$/.test(t));
  if (digits.length === 1 && tokens.length > 1) return { ch: digits[0], sure: tokens.length === 2 };
  // a plain decimal number 32..126 might be a character code, or just a picture number
  if (/^\d{2,3}$/.test(base)) { const n = +base; if (n >= 33 && n <= 126) return { ch: String.fromCharCode(n), sure: false }; }
  return { ch: null };
}

// Name a whole set of files. Returns [{ ch, sure }] in the same order; repeated letters are marked unsure.
export function lettersFromFileNames(names) {
  const out = names.map((n) => letterFromFileName(n));
  // when every name is a plain number, they are picture numbers, not character codes
  const numeric = names.filter((n) => /^\d+$/.test(String(n).replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '')));
  if (numeric.length === names.length && names.length > 3) {
    const nums = numeric.map((n) => parseInt(String(n).replace(/^.*[\\/]/, ''), 10)).sort((a, b) => a - b);
    const looksLikeCodes = nums.every((n) => n >= 32 && n <= 126) && nums.some((n) => n >= 65);
    const digitsOnly = nums.every((n) => n <= 9) && nums.includes(0) && new Set(nums).size === nums.length;
    if (!looksLikeCodes && !digitsOnly) out.forEach((r, i) => { if (/^\d+$/.test(String(names[i]).replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, ''))) { r.ch = null; r.sure = false; } });
  }
  out.forEach((r) => { r.strong = !!r.sure; });
  return markDuplicates(out);
}

// When two pictures claim the same letter: a clear name beats a guess (the guess loses its name),
// and two equally clear names are both marked unsure so you can pick.
export function markDuplicates(labels) {
  const by = new Map();
  labels.forEach((r) => { if (r.ch) (by.get(r.ch) || by.set(r.ch, []).get(r.ch)).push(r); });
  for (const list of by.values()) {
    if (list.length < 2) continue;
    const strong = list.filter((r) => r.strong);
    // guesses lose the name to clear names
    if (strong.length) list.forEach((r) => { if (!r.strong) { r.ch = null; r.sure = false; } });
    // two or more clear names for one letter: you pick
    const left = strong.length ? strong : list;
    if (left.length > 1) left.forEach((r) => { r.sure = false; });
  }
  return labels;
}
