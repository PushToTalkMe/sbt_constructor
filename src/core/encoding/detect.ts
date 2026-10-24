/**
 * Encoding detection for subtitle files.
 * Order: BOM → strict UTF-8 → UTF-16 without BOM → best legacy code page by a text-plausibility score.
 *
 * Legacy code pages covered (WHATWG labels, all understood by TextDecoder):
 *   Cyrillic: windows-1251, koi8-r, ibm866 · Arabic/Persian/Urdu: windows-1256 · Hebrew: windows-1255
 *   Greek: windows-1253 · Thai: windows-874 · Latin: windows-1252 (Western), 1250 (Central European),
 *   1254 (Turkish), 1257 (Baltic), 1258 (Vietnamese) · CJK: gb18030, big5, shift_jis, euc-jp, euc-kr
 */

export interface DecodeResult {
  text: string;
  /** WHATWG encoding label understood by TextDecoder, e.g. "utf-8", "windows-1251". */
  encoding: string;
  /** 0…1 */
  confidence: number;
}

type Script = 'Cyrillic' | 'Arabic' | 'Hebrew' | 'Greek' | 'Latin' | 'Thai';

interface Candidate {
  label: string;
  script: Script;
  /** For Latin code pages: the accented letters typical for its languages. */
  typical?: RegExp;
}

const SINGLE_BYTE: Candidate[] = [
  { label: 'windows-1251', script: 'Cyrillic' },
  { label: 'koi8-r', script: 'Cyrillic' },
  { label: 'ibm866', script: 'Cyrillic' },
  { label: 'windows-1256', script: 'Arabic' },
  { label: 'windows-1255', script: 'Hebrew' },
  { label: 'windows-1253', script: 'Greek' },
  { label: 'windows-874', script: 'Thai' },
  { label: 'windows-1252', script: 'Latin', typical: /[àáâãäåæçèéêëìíîïñòóôõöøùúûüýÿßœ]/i },
  { label: 'windows-1250', script: 'Latin', typical: /[ąćęłńóśźżčďěňřšťůžáéíúýőűäöüôĺľŕ]/i },
  { label: 'windows-1254', script: 'Latin', typical: /[çğıöşüâîûİ]/i },
  { label: 'windows-1257', script: 'Latin', typical: /[ąčęėįšųūžāēģīķļņōŗõäöü]/i },
  { label: 'windows-1258', script: 'Latin', typical: /[àáâãèéêìíòóôõùúýăđơự̀́̃̉]/i },
];
const MULTI_BYTE = ['gb18030', 'big5', 'shift_jis', 'euc-jp', 'euc-kr'];

/** Encodings offered in the UI when the user wants to override the detection. */
export const KNOWN_ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', ...SINGLE_BYTE.map((c) => c.label), ...MULTI_BYTE];

const SCRIPT_RE: Record<Script, RegExp> = {
  Cyrillic: /\p{Script=Cyrillic}/u,
  Arabic: /\p{Script=Arabic}/u,
  Hebrew: /\p{Script=Hebrew}/u,
  Greek: /\p{Script=Greek}/u,
  Latin: /\p{Script=Latin}/u,
  Thai: /\p{Script=Thai}/u,
};
const LETTER_RE = /\p{L}/u;
const MARK_RE = /\p{M}/u;
const UPPER_RE = /\p{Lu}/u;
const LOWER_RE = /\p{Ll}/u;
const CYR_VOWEL_RE = /[аеёиоуыэюяіїєАЕЁИОУЫЭЮЯІЇЄ]/;
/** Typographic punctuation used by many languages; neither for nor against any code page. */
const NEUTRAL_PUNCT = new Set(['¿', '¡', '«', '»', '“', '”', '‘', '’', '„', '…', '–', '—', '•', '€', '§', '°', '±', '·', ' ']);

function decode(bytes: Uint8Array, label: string, fatal = false): string | null {
  try {
    return new TextDecoder(label, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

function bomEncoding(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

/** UTF-16 without BOM: one byte of almost every pair is zero for text with timestamps and digits. */
function guessUtf16(bytes: Uint8Array): string | null {
  const n = Math.min(bytes.length, 4000) & ~1;
  if (n < 20) return null;
  let evenZero = 0, oddZero = 0;
  for (let i = 0; i < n; i += 2) {
    if (bytes[i] === 0) evenZero++;
    if (bytes[i + 1] === 0) oddZero++;
  }
  const half = n / 2;
  if (oddZero / half > 0.4 && evenZero / half < 0.05) return 'utf-16le';
  if (evenZero / half > 0.4 && oddZero / half < 0.05) return 'utf-16be';
  return null;
}

/**
 * How plausible a decoded text is for a code page: non-ASCII characters should be letters
 * typical for that code page, capitals should not appear mid-word, Cyrillic needs a normal share of vowels.
 */
export function plausibility(text: string, cand: Candidate): number {
  let nonAscii = 0, letters = 0, typical = 0, midUpper = 0, upper = 0, cased = 0, replacement = 0;
  let cyr = 0, cyrVowels = 0, mixed = 0, badThai = 0, thai = 0;
  let prevLower = false;
  const script = SCRIPT_RE[cand.script];
  const chars = Array.from(text);
  const asciiLetter = (c: string | undefined) => c !== undefined && /^[A-Za-z]$/.test(c);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const code = ch.codePointAt(0)!;
    if (code < 0x80) { prevLower = code >= 0x61 && code <= 0x7a; continue; }
    if (NEUTRAL_PUNCT.has(ch)) { prevLower = false; continue; }
    nonAscii++;
    if (code === 0xfffd) { replacement++; prevLower = false; continue; }
    if (cand.script === 'Thai' && code >= 0x0e00 && code <= 0x0e7f) {
      thai++;
      // Above/below vowels and tone marks must follow a consonant or another such mark.
      const isMark = code === 0x0e31 || (code >= 0x0e34 && code <= 0x0e3a) || (code >= 0x0e47 && code <= 0x0e4e);
      const prev = chars[i - 1]?.codePointAt(0) ?? 0;
      const next = chars[i + 1]?.codePointAt(0) ?? 0;
      if (isMark && !(prev >= 0x0e01 && prev <= 0x0e2e) && !(prev === 0x0e31 || (prev >= 0x0e34 && prev <= 0x0e3a) || (prev >= 0x0e47 && prev <= 0x0e4e))) badThai++;
      // Leading vowels (เ แ โ ใ ไ) are always followed by a consonant.
      if (code >= 0x0e40 && code <= 0x0e44 && !(next >= 0x0e01 && next <= 0x0e2e)) badThai++;
    }
    if (MARK_RE.test(ch)) { if (cand.typical?.test(ch) || cand.script !== 'Latin') { letters++; typical++; } continue; }
    if (!LETTER_RE.test(ch)) { prevLower = false; continue; }
    letters++;
    if (cand.typical ? cand.typical.test(ch) : script.test(ch)) typical++;
    // A non-Latin letter glued to Latin letters is mojibake of an accented Latin letter.
    if (cand.script !== 'Latin' && (asciiLetter(chars[i - 1]) || asciiLetter(chars[i + 1]))) mixed++;
    if (cand.script === 'Cyrillic' && SCRIPT_RE.Cyrillic.test(ch)) { cyr++; if (CYR_VOWEL_RE.test(ch)) cyrVowels++; }
    if (UPPER_RE.test(ch)) { upper++; cased++; } else if (LOWER_RE.test(ch)) cased++;
    if (prevLower && UPPER_RE.test(ch)) midUpper++;
    prevLower = LOWER_RE.test(ch);
  }
  if (nonAscii === 0) return 0;
  const letterRatio = letters / nonAscii;
  const typicalShare = letters ? typical / letters : 0;
  const upperPenalty = letters ? Math.min(1, (midUpper / letters) * 4) : 0;
  let score = letterRatio * typicalShare * (1 - upperPenalty) - (replacement / nonAscii) * 2;
  if (letters) score *= 1 - Math.min(1, (mixed / letters) * 2);
  // Subtitles are mostly lower case; a text of capitals only is another code page's letters.
  if (cased >= 20 && upper / cased > 0.5) score *= Math.max(0, 1 - (upper / cased - 0.5) * 1.6);
  if (cand.script === 'Cyrillic' && cyr >= 20) {
    // Real Slavic text has ~35–50 % vowels; mojibake from another code page does not.
    const share = cyrVowels / cyr;
    score -= Math.max(0, Math.abs(share - 0.43) - 0.08) * 4;
  }
  if (cand.script === 'Thai' && thai) score -= (badThai / thai) * 4;
  return Math.max(0, score);
}

/** The most frequent characters of each CJK writing system: real text is full of them, mojibake is not. */
const COMMON_CJK: Record<string, string> = {
  'gb18030': '的一是不了人我在有他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实',
  'big5': '的一是不了人我在有他這個們中來上大為和國地到以說時要就出會可也你對生能而子那得於著下自之年過發後作裡用道行所然家種事成方多經麼去法學如都同現當沒動面起看定天分還進好小部其些主樣理心她本前開但因只從想實',
  'shift_jis': 'のにはをたがでてとしれさあいうえおるかなっこだよねもすまんかったですますけどからそれこの私何人日本見行言思',
  'euc-jp': 'のにはをたがでてとしれさあいうえおるかなっこだよねもすまんかったですますけどからそれこの私何人日本見行言思',
  'euc-kr': '이다는의에가고을를하지한그나도로서요어게수것있없아니까네해야내우리말',
};

function cjkScore(text: string, label: string): number {
  const common = COMMON_CJK[label] ?? '';
  let nonAscii = 0, wide = 0, hits = 0, replacement = 0, halfwidthKana = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) continue;
    nonAscii++;
    if (code === 0xfffd) { replacement++; continue; }
    if (code >= 0xff61 && code <= 0xff9f) halfwidthKana++;
    if (/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}　-〿！-｠]/u.test(ch)) wide++;
    if (common.includes(ch)) hits++;
  }
  if (!nonAscii) return 0;
  const shape = wide / nonAscii - (replacement + halfwidthKana) / nonAscii * 3;
  const frequency = wide ? Math.min(1, (hits / wide) * 4) : 0;
  return Math.max(0, shape * (0.5 + 0.5 * frequency));
}

/** Decodes subtitle bytes, detecting the encoding unless `forced` is given. */
export function decodeBytes(bytes: Uint8Array, forced?: string): DecodeResult {
  if (forced) {
    const text = decode(bytes, forced) ?? '';
    return { text: text.replace(/^﻿/, ''), encoding: forced, confidence: 1 };
  }
  const bom = bomEncoding(bytes);
  if (bom) return { text: (decode(bytes, bom) ?? '').replace(/^﻿/, ''), encoding: bom, confidence: 1 };

  const utf8 = decode(bytes, 'utf-8', true);
  if (utf8 !== null) return { text: utf8, encoding: 'utf-8', confidence: /[^\x00-\x7f]/.test(utf8) ? 0.99 : 0.9 };

  const utf16 = guessUtf16(bytes);
  if (utf16) return { text: decode(bytes, utf16) ?? '', encoding: utf16, confidence: 0.9 };

  // A sample is enough for a reliable decision and keeps big files fast.
  const sample = bytes.subarray(0, 96 * 1024);
  let best = { label: 'windows-1252', score: -1 };
  for (const cand of SINGLE_BYTE) {
    const text = decode(sample, cand.label);
    if (text === null) continue;
    const score = plausibility(text, cand);
    if (score > best.score + 1e-9) best = { label: cand.label, score };
  }
  for (const label of MULTI_BYTE) {
    const text = decode(sample, label);
    if (text === null) continue;
    const score = cjkScore(text, label);
    if (score > best.score + 1e-9) best = { label, score };
  }
  return { text: decode(bytes, best.label) ?? '', encoding: best.label, confidence: Math.max(0, Math.min(1, best.score)) };
}
