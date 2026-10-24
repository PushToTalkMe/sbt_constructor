/**
 * Glossary of names and terms: one entry is the same name in several languages,
 * e.g. { en: "Andie", ru: "Энди", fa: "اندی" }. It goes into translation prompts and quality checks.
 */

export interface GlossaryEntry {
  id: string;
  /** Language code → how the name is written in that language. */
  terms: Record<string, string>;
}

const cache = new Map<string, RegExp>();

/** Letters written either way in real files: Persian and Arabic yeh/kaf, ё and е. */
const VARIANTS: Record<string, string> = { 'ی': '[یيى]', 'ي': '[یيى]', 'ى': '[یيى]', 'ک': '[کك]', 'ك': '[کك]', 'е': '[её]', 'ё': '[её]', 'Е': '[ЕЁ]', 'Ё': '[ЕЁ]' };

/** Scripts without spaces between words: a name is simply a substring. */
const NO_SPACES_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/u;

/**
 * Finds a term as a word, case-insensitively. A short ending may follow, so declined forms match too
 * ("Бен" finds "Бена", "Беном") while a longer name does not ("Бен" does not find "Бенжамин").
 */
export function termRegex(term: string): RegExp {
  let re = cache.get(term);
  if (!re) {
    const escaped = term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[یيىکكеёЕЁ]/g, (ch) => VARIANTS[ch]);
    re = NO_SPACES_RE.test(term)
      ? new RegExp(escaped, 'iu')
      : new RegExp(`(?<![\\p{L}\\p{M}])${escaped}[\\p{L}\\p{M}]{0,3}(?![\\p{L}\\p{M}])`, 'iu');
    cache.set(term, re);
  }
  return re;
}

export const hasTerm = (text: string, term: string) => !!term.trim() && termRegex(term).test(text);

/** Source → target pairs for translating `from` → `to`; with `texts`, only names that occur in them. */
export function glossaryPairs(entries: readonly GlossaryEntry[], from: string, to: string, texts?: readonly string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const e of entries) {
    const a = e.terms[from]?.trim(), b = e.terms[to]?.trim();
    if (!a || !b) continue;
    if (texts && !texts.some((t) => hasTerm(t, a))) continue;
    out.push([a, b]);
  }
  return out;
}
