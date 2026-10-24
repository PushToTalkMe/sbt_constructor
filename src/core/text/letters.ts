/** Letter-level clean-ups: Arabic letter forms in Persian text, Latin look-alikes inside Cyrillic words and back. */

const PERSIAN_FORMS: Record<string, string> = {
  'ي': 'ی', 'ى': 'ی', 'ك': 'ک',
  '٠': '۰', '١': '۱', '٢': '۲', '٣': '۳', '٤': '۴', '٥': '۵', '٦': '۶', '٧': '۷', '٨': '۸', '٩': '۹',
};
const ARABIC_FORMS_RE = /[يىك٠-٩]/g;

export const hasArabicForms = (text: string) => /[يىك٠-٩]/.test(text);

/** Arabic yeh/kaf and Arabic-Indic digits → the Persian ones. */
export const toPersianLetters = (text: string) => text.replace(ARABIC_FORMS_RE, (ch) => PERSIAN_FORMS[ch]);

const LATIN_TO_CYRILLIC: Record<string, string> = {
  A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У',
  a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', x: 'х', y: 'у',
};
const CYRILLIC_TO_LATIN: Record<string, string> = Object.fromEntries(Object.entries(LATIN_TO_CYRILLIC).filter(([l]) => l !== 'Y' && l !== 'y').map(([l, c]) => [c, l]));

const WORD_RE = /[\p{L}\p{M}]+/gu;
const CYR_RE = /\p{Script=Cyrillic}/gu;
const LAT_RE = /\p{Script=Latin}/gu;
const count = (w: string, re: RegExp) => (w.match(re) ?? []).length;

/** Fixes one word written with letters of two alphabets ("Bы" with a Latin B); null when it is not such a word. */
function fixWord(word: string): string | null {
  const cyr = count(word, CYR_RE), lat = count(word, LAT_RE);
  if (!cyr || !lat) return null;
  const map = cyr >= lat ? LATIN_TO_CYRILLIC : CYRILLIC_TO_LATIN;
  const fixed = [...word].map((ch) => map[ch] ?? ch).join('');
  // Only when every foreign letter had a look-alike; otherwise it is something else (e.g. a brand name).
  return count(fixed, cyr >= lat ? LAT_RE : CYR_RE) === 0 ? fixed : null;
}

export const hasMixedAlphabets = (text: string) => [...text.matchAll(WORD_RE)].some((m) => fixWord(m[0]) !== null);

export const fixMixedAlphabets = (text: string) => text.replace(WORD_RE, (w) => fixWord(w) ?? w);
