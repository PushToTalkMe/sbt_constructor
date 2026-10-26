/// <reference lib="webworker" />
/**
 * Spell checking off the main thread with Hunspell itself (WebAssembly): the dictionaries of LibreOffice load in
 * 0.1–0.4 s and check a word in microseconds; suggestions take up to 0.1 s.
 */
import { alphabetOf, verdictOf, type Verdict } from '../core/text/spelling';
import { createSpeller, type Speller } from './hunspell';

type Request =
  | { id: number; type: 'load'; lang: string; aff: ArrayBuffer; dic: ArrayBuffer }
  | { id: number; type: 'check'; lang: string; words: string[] }
  | { id: number; type: 'suggest'; lang: string; word: string };

const spellers = new Map<string, { speller: Speller; alphabet: string[] }>();

async function handle(r: Request): Promise<unknown> {
  if (r.type === 'load') {
    spellers.get(r.lang)?.speller.dispose();
    const speller = await createSpeller(r.lang, new Uint8Array(r.aff), new Uint8Array(r.dic));
    spellers.set(r.lang, { speller, alphabet: alphabetOf(new TextDecoder().decode(r.dic), r.lang) });
    return true;
  }
  const s = spellers.get(r.lang);
  if (!s) throw new Error(`no dictionary for ${r.lang}`);
  if (r.type === 'check') {
    const out: Record<string, Verdict> = {};
    for (const w of r.words) out[w] = verdictOf(w, (x) => s.speller.spell(x), s.alphabet);
    return out;
  }
  return s.speller.suggest(r.word).slice(0, 5);
}

self.onmessage = (e: MessageEvent<Request>) => {
  handle(e.data).then(
    (result) => self.postMessage({ id: e.data.id, result }),
    (error: unknown) => self.postMessage({ id: e.data.id, error: error instanceof Error ? error.message : String(error) }),
  );
};
