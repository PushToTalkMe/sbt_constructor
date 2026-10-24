import type { Direction } from '../model/types';

/**
 * Language guess from the letters and frequent words of the text. Good enough to label a track;
 * the user can always pick another language.
 */
export interface LanguageGuess {
  lang: string;
  dir: Direction;
}

const RTL_LANGS = new Set(['ar', 'fa', 'he', 'ur', 'ps', 'yi', 'ku', 'sd', 'ug', 'dv']);

/** Languages offered in the UI (most widely used first), plus anything Intl can name. */
export const LANGUAGE_OPTIONS = [
  'ru', 'fa', 'en', 'zh-Hans', 'zh-Hant', 'es', 'ar', 'hi', 'bn', 'pt', 'fr', 'de', 'ja', 'ko', 'tr', 'it', 'id', 'vi',
  'ur', 'uk', 'pl', 'nl', 'th', 'he', 'el', 'ro', 'cs', 'hu', 'sv', 'ms', 'ta', 'te', 'mr', 'gu', 'pa', 'kk', 'uz', 'az',
  'ka', 'hy', 'be', 'bg', 'sr', 'hr', 'fi', 'da', 'no', 'ps', 'tg', 'tl', 'sw', 'am',
];

const STOPWORDS: Record<string, string[]> = {
  en: ['the', 'you', 'and', 'is', 'to', 'it', 'what', 'that', 'this', 'don\'t'],
  es: ['que', 'de', 'no', 'la', 'el', 'es', 'y', 'en', 'lo', 'por'],
  fr: ['le', 'la', 'de', 'et', 'les', 'vous', 'je', 'est', 'pas', 'un'],
  de: ['der', 'die', 'und', 'ich', 'nicht', 'das', 'ist', 'du', 'sie', 'es'],
  it: ['che', 'di', 'non', 'il', 'la', 'un', 'per', 'sono', 'mi', 'è'],
  pt: ['que', 'não', 'de', 'o', 'é', 'um', 'você', 'eu', 'para', 'com'],
  nl: ['de', 'het', 'een', 'en', 'ik', 'je', 'niet', 'dat', 'is', 'van'],
  tr: ['bir', 've', 'bu', 'ne', 'ben', 'sen', 'için', 'mi', 'değil', 'çok'],
  pl: ['nie', 'się', 'to', 'jest', 'że', 'na', 'co', 'jak', 'mnie', 'tak'],
  sv: ['och', 'det', 'att', 'jag', 'inte', 'är', 'du', 'en', 'som', 'har'],
  id: ['yang', 'dan', 'tidak', 'ini', 'itu', 'aku', 'kamu', 'ada', 'apa', 'saya'],
  vi: ['không', 'là', 'tôi', 'của', 'và', 'có', 'này', 'một', 'những', 'anh'],
  ro: ['și', 'nu', 'este', 'că', 'în', 'pe', 'la', 'ce', 'să', 'eu'],
  cs: ['je', 'to', 'se', 'na', 'že', 'ne', 'jsem', 'si', 'co', 'tak'],
  hu: ['a', 'az', 'és', 'hogy', 'nem', 'van', 'egy', 'meg', 'ez', 'igen'],
  tl: ['ang', 'ng', 'sa', 'mga', 'hindi', 'ako', 'ka', 'na', 'ko', 'mo'],
};

const SCRIPT_TESTS: Array<[name: string, re: RegExp]> = [
  ['Cyrillic', /\p{Script=Cyrillic}/gu],
  ['Arabic', /\p{Script=Arabic}/gu],
  ['Hebrew', /\p{Script=Hebrew}/gu],
  ['Greek', /\p{Script=Greek}/gu],
  ['Han', /\p{Script=Han}/gu],
  ['Kana', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ['Hangul', /\p{Script=Hangul}/gu],
  ['Thai', /\p{Script=Thai}/gu],
  ['Devanagari', /\p{Script=Devanagari}/gu],
  ['Bengali', /\p{Script=Bengali}/gu],
  ['Tamil', /\p{Script=Tamil}/gu],
  ['Telugu', /\p{Script=Telugu}/gu],
  ['Gujarati', /\p{Script=Gujarati}/gu],
  ['Gurmukhi', /\p{Script=Gurmukhi}/gu],
  ['Kannada', /\p{Script=Kannada}/gu],
  ['Malayalam', /\p{Script=Malayalam}/gu],
  ['Sinhala', /\p{Script=Sinhala}/gu],
  ['Khmer', /\p{Script=Khmer}/gu],
  ['Lao', /\p{Script=Lao}/gu],
  ['Myanmar', /\p{Script=Myanmar}/gu],
  ['Ethiopic', /\p{Script=Ethiopic}/gu],
  ['Georgian', /\p{Script=Georgian}/gu],
  ['Armenian', /\p{Script=Armenian}/gu],
  ['Latin', /\p{Script=Latin}/gu],
];

const SIMPLE_SCRIPT_LANG: Record<string, string> = {
  Hebrew: 'he', Greek: 'el', Hangul: 'ko', Thai: 'th', Devanagari: 'hi', Bengali: 'bn', Tamil: 'ta', Telugu: 'te',
  Gujarati: 'gu', Gurmukhi: 'pa', Kannada: 'kn', Malayalam: 'ml', Sinhala: 'si', Khmer: 'km', Lao: 'lo', Myanmar: 'my',
  Ethiopic: 'am', Georgian: 'ka', Armenian: 'hy', Kana: 'ja',
};

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

function latinLanguage(sample: string): string {
  const words = sample.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  const freq = new Map<string, number>();
  for (const w of words) freq.set(w, (freq.get(w) ?? 0) + 1);
  let best = 'en', bestScore = -1;
  for (const [code, list] of Object.entries(STOPWORDS)) {
    const score = list.reduce((sum, w) => sum + (freq.get(w) ?? 0), 0);
    if (score > bestScore) { best = code; bestScore = score; }
  }
  return best;
}

export function guessLanguage(text: string): LanguageGuess {
  // Timestamps and tags are noise for this purpose.
  const sample = text.slice(0, 80_000).replace(/<[^>]+>|\{[^}]*\}|\d+:\d+:\d+[,.]\d+/g, ' ');
  const scripts = SCRIPT_TESTS.map(([name, re]) => [name, count(sample, re)] as const).sort((a, b) => b[1] - a[1]);
  const [script, n] = scripts[0];
  let lang: string;
  if (n === 0) lang = 'und';
  else if (script === 'Cyrillic') {
    if (/[їєґ]/i.test(sample) || count(sample, /і/gi) > count(sample, /ы/gi)) lang = 'uk';
    else if (/ў/i.test(sample)) lang = 'be';
    else if (/[ђћџљњ]/i.test(sample)) lang = 'sr';
    else if (/[ѓќѕ]/i.test(sample)) lang = 'mk';
    else if (/[әғқңөұүһі]/i.test(sample)) lang = 'kk';
    else if (!/[ыэ]/i.test(sample) && count(sample, /ъ/gi) > 5) lang = 'bg';
    else lang = 'ru';
  } else if (script === 'Arabic') {
    if (/[ٹڈڑںے]/.test(sample)) lang = 'ur';
    else if (/[پچژگ]/.test(sample) || /[کی]/.test(sample)) lang = 'fa';
    else lang = 'ar';
  } else if (script === 'Han') {
    const kana = scripts.find(([s]) => s === 'Kana')![1];
    if (kana > n * 0.1) lang = 'ja';
    else {
      const trad = count(sample, /[這們來為國說時會對過發後裡麼樣還]/g);
      const simp = count(sample, /[这们来为国说时会对过发后里么样还]/g);
      lang = trad > simp ? 'zh-Hant' : 'zh-Hans';
    }
  } else if (script === 'Latin') lang = latinLanguage(sample);
  else lang = SIMPLE_SCRIPT_LANG[script] ?? 'und';
  return { lang, dir: isRtlLanguage(lang) ? 'rtl' : 'ltr' };
}

export const isRtlLanguage = (lang: string) => RTL_LANGS.has(lang.split('-')[0]);

/** Language name in its own language ("فارسی", "Русский"); falls back to the code. */
export function nativeLanguageName(lang: string): string {
  try {
    const name = new Intl.DisplayNames([lang], { type: 'language' }).of(lang);
    return name ? name.charAt(0).toLocaleUpperCase(lang) + name.slice(1) : lang;
  } catch {
    return lang;
  }
}

/** Language name in the interface language ("персидский"). */
export function languageName(lang: string, uiLang: string): string {
  try {
    return new Intl.DisplayNames([uiLang], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
}
