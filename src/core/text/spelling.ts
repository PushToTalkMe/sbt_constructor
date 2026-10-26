/**
 * Spell checking without noise. A dictionary flags far too much in film subtitles: names, slang, spoken forms,
 * hyphenated words. A word is reported only when
 *  - it is written in the language's own alphabet, has at least 3 letters, is no name or acronym
 *    (capitals count only at the start of a sentence);
 *  - the dictionary does not know it (nor its "ё → е" form, nor its hyphen parts), but does know a word one letter
 *    away from it (a letter missing, extra, swapped or wrong) — which is what a typo looks like;
 *  - it is rare in its track (a word used 3+ times is meant: a name, a nickname, a term).
 * The dictionary itself lives in a worker (features/spelling); everything here is pure.
 */
import { fixMixedAlphabets, toPersianLetters } from './letters';

/** Alphabets: a word in another one (an English name in Russian text) is not checked. */
const SCRIPT: Array<[RegExp, RegExp]> = [
  [/^(ru|uk|be|bg|sr|mk|kk|ky|tg|mn)$/, /^\p{Script=Cyrillic}+$/u],
  [/^(fa|ar|ur|ps)$/, /^[\p{Script=Arabic}‌]+$/u],
  [/^(he|yi)$/, /^\p{Script=Hebrew}+$/u],
  [/^el$/, /^\p{Script=Greek}+$/u],
  [/^hy$/, /^\p{Script=Armenian}+$/u],
  [/^ka$/, /^\p{Script=Georgian}+$/u],
];
/** Languages written without spaces between words: no spell checking. */
const NO_SPACES_RE = /^(zh|ja|th|lo|km|my|bo)/;

const scriptOf = (lang: string) => {
  const base = lang.split('-')[0];
  return SCRIPT.find(([l]) => l.test(base))?.[1] ?? /^\p{Script=Latin}+$/u;
};

export const isSpellable = (lang: string) => !NO_SPACES_RE.test(lang);

const WORD_RE = /[\p{L}\p{M}‌]+(?:['’-][\p{L}\p{M}‌]+)*/gu;

export interface SpellToken {
  /** As written in the line. */
  word: string;
  start: number;
  end: number;
  /** The form looked up: alphabet look-alikes and letter forms fixed, accents dropped, lower case. */
  key: string;
}

/** The form a word is looked up in. */
export function spellKey(word: string, lang: string): string {
  let w = word.replace(/[́̀ـ]/g, '').replace(/’/g, "'");
  if (/^(fa|ur|ps)$/.test(lang)) w = toPersianLetters(w);
  else if (scriptOf(lang).source.includes('Cyrillic')) w = fixMixedAlphabets(w);
  return w.toLocaleLowerCase(lang);
}

/** Words of one visible line (no tags) worth asking the dictionary about. */
export function spellTokens(line: string, lang: string): SpellToken[] {
  if (!isSpellable(lang)) return [];
  const script = scriptOf(lang);
  const out: SpellToken[] = [];
  for (const m of line.matchAll(WORD_RE)) {
    const word = m[0];
    const fixed = spellKey(word, lang);
    const letters = fixed.replace(/['-]/g, '');
    if ([...letters.replace(/‌/g, '')].length < 3 || !script.test(letters)) continue;
    // Capitals: ALL CAPS is an acronym or a caption, a capital letter is a name — or the start of a sentence, which
    // cannot be told apart from a name there (typos in such words are left to the model).
    const original = word.replace(/[́̀]/g, '');
    if (original !== original.toLocaleLowerCase(lang)) continue;
    // Stuttering and sounds ("ням-нямка", "ш-ш-ш"): parts this short are not words.
    if (fixed.includes('-') && fixed.split('-').some((p) => [...p].length < 4)) continue;
    out.push({ word, start: m.index!, end: m.index! + word.length, key: fixed });
  }
  return out;
}

/** Every key in a text (all lines), to look up once. */
export function spellKeys(text: string, lang: string): string[] {
  return text.split('\n').flatMap((l) => spellTokens(l, lang).map((t) => t.key));
}

// ---------------------------------------------------------------- what the dictionary says

export type Verdict = 'ok' | 'typo' | 'unknown';

/** Russian particles written with a hyphen ("кто-то", "кое-что", "скажи-ка"). */
const PARTICLES = new Set(['то', 'либо', 'нибудь', 'ка', 'таки', 'де', 'с', 'кое', 'кой']);

/**
 * The verdict for one key, given the dictionary's `correct` and its alphabet (for the one-letter neighbours).
 * Kept here, not in the worker, so it can be tested with a word list.
 */
export function verdictOf(key: string, correct: (w: string) => boolean, alphabet: readonly string[]): Verdict {
  const known = (w: string) => correct(w) || (w.includes('ё') && correct(w.replace(/ё/g, 'е')));
  if (known(key)) return 'ok';
  if (key.includes('-')) {
    const parts = key.split('-');
    if (parts.every((p) => PARTICLES.has(p) || known(p))) return 'ok';
    // A typo in one part makes the whole word a typo; otherwise it is just unknown.
    return parts.some((p) => !PARTICLES.has(p) && !known(p) && nearKnown(p, known, alphabet)) ? 'typo' : 'unknown';
  }
  return nearKnown(key, known, alphabet) ? 'typo' : 'unknown';
}

/** Is there a known word one edit away (a letter dropped, added, replaced, or two neighbours swapped)? */
function nearKnown(word: string, known: (w: string) => boolean, alphabet: readonly string[]): boolean {
  const ch = [...word];
  const n = ch.length;
  const join = (a: string[]) => a.join('');
  for (let i = 0; i < n; i++) {
    if (n > 3 && known(join([...ch.slice(0, i), ...ch.slice(i + 1)]))) return true;
    if (i < n - 1 && ch[i] !== ch[i + 1] && known(join([...ch.slice(0, i), ch[i + 1], ch[i], ...ch.slice(i + 2)]))) return true;
  }
  for (let i = 0; i <= n; i++) {
    for (const a of alphabet) {
      if (i < n && a !== ch[i] && known(join([...ch.slice(0, i), a, ...ch.slice(i + 1)]))) return true;
      if (known(join([...ch.slice(0, i), a, ...ch.slice(i)]))) return true;
    }
  }
  return false;
}

/**
 * Languages whose subtitles are written the way people speak (Persian: خودشون for خودشان, کارمندا for کارمندان):
 * the dictionary takes nearly every spoken form for a typo, so there only the model checks spelling.
 */
export const SPOKEN_WRITING = new Set(['fa', 'ar', 'ur', 'ps']);

/** Letters of a language, from its dictionary's words (lower case). */
export function alphabetOf(dic: string, lang: string): string[] {
  const letters = new Set<string>();
  const script = scriptOf(lang);
  for (const line of dic.slice(0, 400_000).split('\n')) {
    const word = line.split('/')[0];
    for (const c of word.toLocaleLowerCase(lang)) if (script.test(c)) letters.add(c);
  }
  return [...letters];
}

// ---------------------------------------------------------------- reported words

/** Uses of each key in a track (a word used often is meant). */
export function keyCounts(texts: Iterable<string>, lang: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of texts) for (const k of spellKeys(text, lang)) counts.set(k, (counts.get(k) ?? 0) + 1);
  return counts;
}

/** A word used this often in its track is not reported. */
export const MEANT_COUNT = 3;

/**
 * The text with one word replaced (the first time it stands as a whole word): a suggestion taken from the menu.
 * A capital at the start of the word is kept.
 */
export function replaceWord(text: string, word: string, replacement: string): string {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![\\p{L}\\p{M}])${escaped}(?![\\p{L}\\p{M}])`, 'u');
  return text.replace(re, () => {
    const first = word.charAt(0);
    return first !== first.toLocaleLowerCase() ? replacement.charAt(0).toLocaleUpperCase() + replacement.slice(1) : replacement;
  });
}

/** Reported words of a visible line, with their places (for underlining). */
export function typoTokens(line: string, lang: string, isTypo: (key: string) => boolean): SpellToken[] {
  return spellTokens(line, lang).filter((t) => isTypo(t.key));
}
