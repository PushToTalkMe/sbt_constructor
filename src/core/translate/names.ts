/**
 * Finding names for the glossary without a model:
 * - in scripts with capital letters, words that are capitalised inside sentences and never written in lower case;
 * - in another language, the word that appears in the same rows as the name (works for any script).
 */
import { plainText } from '../text/layout';
import { fixMixedAlphabets } from '../text/letters';
import { hasTerm } from './glossary';

export interface NameCandidate {
  name: string;
  count: number;
}

const WORD_RE = /[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu;
/** Capitalised for grammar, not because they are names. */
const NOT_NAMES = /^(I['’]\w*|Mr|Mrs|Ms|Dr|St|OK|Ok|Okay|Oh|Hey|Hi|Yes|No|God|Вы|Вас|Вам|Вами|Ваш\p{L}*|Боже|Господи|Бог\p{L}*)$/u;

const cleanWord = (w: string) => w.replace(/['’-]+$/, '');

/** Sentences of a subtitle: line breaks join a sentence unless a new speaker starts. */
function sentences(text: string): string[] {
  return fixMixedAlphabets(plainText(text))
    .replace(/\n(?!\s*[-–—])/g, ' ')
    .split(/(?<=[.!?…])\s+|\n/)
    .map((s) => s.replace(/^[\s\-–—"«“„'(]+/, ''))
    .filter(Boolean);
}

/** Likely names in texts written in a script with capital letters (Latin, Cyrillic, Greek…). */
export function extractNames(texts: readonly string[], limit = 60): NameCandidate[] {
  const inside = new Map<string, number>(), total = new Map<string, number>(), lower = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const text of texts) {
    for (const sentence of sentences(text)) {
      const words = [...sentence.matchAll(WORD_RE)].map((m) => cleanWord(m[0]));
      words.forEach((w, i) => {
        if (/^\p{Lu}/u.test(w)) {
          bump(total, w);
          if (i > 0) bump(inside, w);
        } else if (/^\p{Ll}/u.test(w)) bump(lower, w.toLocaleLowerCase());
      });
    }
  }
  let found: NameCandidate[] = [];
  for (const [w, n] of inside) {
    const isAcronym = w.length > 1 && w === w.toLocaleUpperCase();
    if (n < 2 || [...w].length < 2 || isAcronym || NOT_NAMES.test(w)) continue;
    if ((lower.get(w.toLocaleLowerCase()) ?? 0) > n * 0.1) continue; // an ordinary word, sometimes capitalised
    found.push({ name: w, count: total.get(w) ?? n });
  }
  // Declined forms of one name ("Бен", "Бена", "Беном") count as that name.
  found.sort((a, b) => a.name.length - b.name.length);
  const merged: NameCandidate[] = [];
  for (const c of found) {
    const base = merged.find((m) => [...m.name].length >= 3 && c.name.startsWith(m.name) && c.name.length - m.name.length <= 3);
    if (base) base.count += c.count; else merged.push({ ...c });
  }
  found = merged.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return found.slice(0, limit);
}

/**
 * For each name, the word of the other language that shares the most rows with it (Dice coefficient).
 * `rows` are [text with the name's language, text in the other language] of the same screen moment.
 */
export function matchNames(rows: ReadonlyArray<readonly [string, string]>, names: readonly string[], minScore = 0.5): Map<string, string> {
  const docs = rows.map(([, b]) => {
    const forms = new Map<string, string>();
    for (const m of plainText(b).matchAll(WORD_RE)) {
      const w = cleanWord(m[0]);
      if ([...w].length >= 2) forms.set(w.toLocaleLowerCase(), w);
    }
    return forms;
  });
  const df = new Map<string, number>();
  const spelling = new Map<string, Map<string, number>>();
  for (const forms of docs) {
    for (const [key, w] of forms) {
      df.set(key, (df.get(key) ?? 0) + 1);
      const sp = spelling.get(key) ?? new Map<string, number>();
      sp.set(w, (sp.get(w) ?? 0) + 1);
      spelling.set(key, sp);
    }
  }
  const found: Array<{ name: string; key: string; score: number }> = [];
  for (const name of names) {
    const hits = rows.map(([a]) => hasTerm(a, name));
    const n = hits.filter(Boolean).length;
    if (n < 2) continue;
    const together = new Map<string, number>();
    docs.forEach((forms, i) => { if (hits[i]) for (const key of forms.keys()) together.set(key, (together.get(key) ?? 0) + 1); });
    let best = '', bestScore = 0;
    for (const [key, ab] of together) {
      // The partner must be there in at least a third of the rows with the name (translators often drop names in address).
      if (ab < Math.max(2, Math.ceil(n / 3))) continue;
      const score = (2 * ab) / (n + df.get(key)!);
      if (score > bestScore) { bestScore = score; best = key; }
    }
    if (best && bestScore >= minScore) found.push({ name, key: best, score: bestScore });
  }
  // One word can be the partner of one name only: "Celine" and "Dion" both pointing at "concert" is noise.
  const owner = new Map<string, { name: string; score: number }>();
  for (const f of found) if (!owner.has(f.key) || owner.get(f.key)!.score < f.score) owner.set(f.key, f);
  const out = new Map<string, string>();
  for (const f of found) {
    if (owner.get(f.key)!.name !== f.name) continue;
    const sp = [...spelling.get(f.key)!.entries()].sort((a, b) => b[1] - a[1]);
    // Prefer a capitalised spelling where the script has capitals.
    out.set(f.name, (sp.find(([w]) => /^\p{Lu}/u.test(w)) ?? sp[0])[0]);
  }
  return out;
}
