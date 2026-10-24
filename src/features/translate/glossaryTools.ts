/**
 * Filling the glossary: names found in the texts (no model needed) and their spelling in the other
 * languages — taken from the aligned rows, or asked from the model.
 */
import { withTiming } from '@core/merge/grid';
import type { Track } from '@core/model/types';
import { toPersianLetters } from '@core/text/letters';
import type { GlossaryEntry } from '@core/translate/glossary';
import { extractNames, matchNames } from '@core/translate/names';
import { buildNamesMessages, parseNumbered } from '@core/translate/prompt';
import { translateOffline } from '@features/offlineTranslator/engine';
import { makeTextOf } from '@features/project/selectors';
import { newId, useProject } from '@features/project/store';
import { chat, useLlm } from './providers';

const MAX_NAMES = 40;
const tidy = (term: string, lang: string) => (lang === 'fa' ? toPersianLetters(term) : term);

/** Scripts with capital letters, where names stand out by themselves. */
const hasCapitals = (texts: readonly string[]) => {
  const sample = texts.slice(0, 400).join(' ');
  const letters = (sample.match(/\p{L}/gu) ?? []).length;
  return letters > 0 && (sample.match(/\p{Lu}/gu) ?? []).length / letters > 0.02;
};

const sameTerm = (a: string | undefined, b: string) => !!a && a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** Finds names and fills in their spelling in the other tracks. Returns how many entries were added or completed. */
export function findNames(): number {
  const s = useProject.getState();
  const rows = withTiming(s.run?.grid ?? [], s.timing);
  const textOf = makeTextOf(s.referenceId, s.edits);
  const ordered: Track[] = [...s.tracks].sort((a, b) => Number(b.id === s.referenceId) - Number(a.id === s.referenceId));
  const textsOf = (tr: Track) => (rows.length ? rows.map((r) => textOf(r, tr.id)) : tr.cues.map((c) => c.text));
  const entries: GlossaryEntry[] = s.glossary.map((e) => ({ ...e, terms: { ...e.terms } }));
  let changed = 0;

  for (const source of ordered) {
    const texts = textsOf(source);
    if (!hasCapitals(texts)) continue;
    const found = extractNames(texts, MAX_NAMES).map((n) => n.name);
    const fresh = found.filter((name) => !entries.some((e) => sameTerm(e.terms[source.lang], name)));
    for (const name of fresh.slice(0, Math.max(0, MAX_NAMES - entries.length))) {
      entries.push({ id: newId('g'), terms: { [source.lang]: name } });
      changed++;
    }
    if (!rows.length) continue;
    // The same name in the other languages: the word that keeps appearing in the same rows.
    for (const other of ordered) {
      if (other.lang === source.lang) continue;
      const pairs = rows.map((r) => [textOf(r, source.id), textOf(r, other.id)] as const);
      const names = entries.filter((e) => e.terms[source.lang] && !e.terms[other.lang]).map((e) => e.terms[source.lang]);
      for (const [name, partner] of matchNames(pairs, names)) {
        const entry = entries.find((e) => e.terms[source.lang] === name)!;
        if (entries.some((e) => sameTerm(e.terms[other.lang], partner))) continue;
        entry.terms[other.lang] = tidy(partner, other.lang);
        changed++;
      }
    }
  }
  if (changed) s.setGlossary(entries);
  return changed;
}

/** Asks the model how names without a spelling in `lang` should be written. Returns how many were filled. */
export async function suggestNames(lang: string, signal?: AbortSignal): Promise<number> {
  const s = useProject.getState();
  const reference = s.tracks.find((x) => x.id === s.referenceId);
  const langs = [...new Set([reference?.lang, ...s.tracks.map((x) => x.lang)].filter((l): l is string => !!l && l !== lang))];
  const missing = s.glossary.filter((e) => !e.terms[lang]?.trim());
  const llm = useLlm.getState();
  const filled = new Map<string, string>();
  for (const from of langs) {
    const group = missing.filter((e) => !filled.has(e.id) && e.terms[from]?.trim());
    if (!group.length) continue;
    const names = group.map((e) => e.terms[from]);
    // The built-in translator translates the names as text (its models must be downloaded); a model server is asked to transliterate.
    const answers = llm.kind === 'builtin'
      ? await translateOffline(names, from, lang)
      : parseNumbered(await chat(llm, buildNamesMessages(from, lang, names), signal), group.length);
    answers.forEach((name, i) => {
      if (name) filled.set(group[i].id, tidy(name.replace(/^["«“]|["»”.]$/g, '').trim(), lang));
    });
  }
  if (filled.size) {
    useProject.getState().setGlossary(useProject.getState().glossary.map((e) => (filled.has(e.id) ? { ...e, terms: { ...e.terms, [lang]: filled.get(e.id)! } } : e)));
  }
  return filled.size;
}
