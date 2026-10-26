/**
 * Spell checking of the project's texts: which dictionaries are on the device and loaded, what the dictionary said
 * about each word, and the check the screens use (underlines in the table, "Possible typo" issues).
 * Words are looked up in the worker once; new and edited texts only send their new words.
 */
import { useMemo } from 'react';
import { create } from 'zustand';
import { keyCounts, MEANT_COUNT, spellKey, spellKeys, spellTokens, type SpellToken, type Verdict } from '@core/text/spelling';
import type { Track } from '@core/model/types';
import { plainText } from '@core/text/layout';
import type { GlossaryEntry } from '@core/translate/glossary';
import { useProject } from '@features/project/store';
import { dictionaryFor, downloadDictionary, removeDictionary, storedDictionary } from './dictionaries';

export type DictStatus = 'missing' | 'downloading' | 'loading' | 'ready' | 'error';

interface SpellState {
  status: Record<string, DictStatus>;
  progress: Record<string, number>;
  error: Record<string, string>;
  /** Language → looked-up key → verdict. */
  verdicts: Record<string, Record<string, Verdict>>;
  /** Language → key → the dictionary's suggestions. */
  suggestions: Record<string, Record<string, string[]>>;
}

export const useSpelling = create<SpellState>(() => ({ status: {}, progress: {}, error: {}, verdicts: {}, suggestions: {} }));

const baseLang = (lang: string) => lang.split('-')[0];
const patch = <K extends keyof SpellState>(key: K, lang: string, value: SpellState[K][string]) =>
  useSpelling.setState((s) => ({ [key]: { ...s[key], [lang]: value } }) as Partial<SpellState>);

// ---------------------------------------------------------------- the worker

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function call<T>(message: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    if (typeof Worker === 'undefined') return Promise.reject(new Error('no workers here'));
    worker = new Worker(new URL('../../workers/spell.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error)); else p.resolve(e.data.result);
    };
    // A worker that could not start answers nothing: everything waiting fails, the next call starts a new one.
    worker.onerror = (e) => {
      e.preventDefault();
      for (const p of pending.values()) p.reject(new Error(e.message || 'spell checker failed to start'));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ id, ...message }, transfer);
  });
}

// ---------------------------------------------------------------- dictionaries

const loading = new Map<string, Promise<boolean>>();

async function load(lang: string, files: { aff: ArrayBuffer; dic: ArrayBuffer }): Promise<boolean> {
  patch('status', lang, 'loading');
  try {
    await call({ type: 'load', lang, aff: files.aff, dic: files.dic }, [files.aff, files.dic]);
    patch('status', lang, 'ready');
    scheduleCheck();
    return true;
  } catch (e) {
    patch('status', lang, 'error');
    patch('error', lang, e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** Loads the language's dictionary if it is on the device; marks it missing otherwise. */
export function ensureDictionary(lang: string): Promise<boolean> {
  const l = baseLang(lang);
  if (!dictionaryFor(l)) return Promise.resolve(false);
  let p = loading.get(l);
  if (!p) {
    p = storedDictionary(l).then((files) => {
      if (files) return load(l, files);
      patch('status', l, 'missing');
      loading.delete(l);
      return false;
    });
    loading.set(l, p);
  }
  return p;
}

export async function downloadAndLoad(lang: string): Promise<boolean> {
  const l = baseLang(lang);
  patch('status', l, 'downloading');
  patch('progress', l, 0);
  try {
    const files = await downloadDictionary(l, (p) => patch('progress', l, p));
    const ok = load(l, files);
    loading.set(l, ok);
    return await ok;
  } catch (e) {
    patch('status', l, 'error');
    patch('error', l, e instanceof Error ? e.message : String(e));
    return false;
  }
}

export async function forgetDictionary(lang: string): Promise<void> {
  const l = baseLang(lang);
  await removeDictionary(l);
  loading.delete(l);
  useSpelling.setState((s) => ({ status: { ...s.status, [l]: 'missing' }, verdicts: { ...s.verdicts, [l]: {} } }));
}

/** The dictionary's suggestions for some words (asked once each). */
export async function loadSuggestions(lang: string, keys: readonly string[]): Promise<void> {
  const l = baseLang(lang);
  if (useSpelling.getState().status[l] !== 'ready') return;
  for (const key of keys) {
    if (useSpelling.getState().suggestions[l]?.[key]) continue;
    try {
      const list = await call<string[]>({ type: 'suggest', lang: l, word: key });
      useSpelling.setState((s) => ({ suggestions: { ...s.suggestions, [l]: { ...s.suggestions[l], [key]: list } } }));
    } catch { /* the dictionary was removed meanwhile */ }
  }
}

// ---------------------------------------------------------------- checking the project's words

/** Every text of a track: as loaded, and as edited. */
function textsOf(track: Track, edits: Record<string, string>): string[] {
  const prefix = `${track.id}|`;
  return [...track.cues.map((c) => c.text), ...Object.entries(edits).filter(([k]) => k.startsWith(prefix)).map(([, v]) => v)];
}

let timer: ReturnType<typeof setTimeout> | undefined;
let checking = false;

function scheduleCheck() {
  clearTimeout(timer);
  timer = setTimeout(() => void checkNewWords(), 250);
}

/** Sends the words the worker has not judged yet; dictionaries of new languages are loaded first. */
async function checkNewWords() {
  if (checking) { scheduleCheck(); return; }
  checking = true;
  try {
    const { tracks, edits } = useProject.getState();
    const byLang = new Map<string, Set<string>>();
    for (const track of tracks) {
      const l = baseLang(track.lang);
      if (!dictionaryFor(l)) continue;
      if (useSpelling.getState().status[l] === undefined) void ensureDictionary(l);
      if (useSpelling.getState().status[l] !== 'ready') continue;
      const known = useSpelling.getState().verdicts[l] ?? {};
      const set = byLang.get(l) ?? new Set<string>();
      for (const text of textsOf(track, edits)) for (const k of spellKeys(text, track.lang)) if (!(k in known)) set.add(k);
      byLang.set(l, set);
    }
    for (const [l, keys] of byLang) {
      if (!keys.size) continue;
      const result = await call<Record<string, Verdict>>({ type: 'check', lang: l, words: [...keys] });
      useSpelling.setState((s) => ({ verdicts: { ...s.verdicts, [l]: { ...s.verdicts[l], ...result } } }));
    }
  } catch { /* no worker (tests) or the dictionary went away */ } finally {
    checking = false;
  }
}

// New tracks and edited texts bring new words.
useProject.subscribe((s, prev) => { if (s.tracks !== prev.tracks || s.edits !== prev.edits) scheduleCheck(); });

/** Start: the dictionaries already downloaded are loaded for the project's languages. */
export function startSpelling() {
  for (const track of useProject.getState().tracks) void ensureDictionary(track.lang);
  scheduleCheck();
}

// ---------------------------------------------------------------- the check the screens use

export interface SpellCheck {
  /** Reported words of one visible line (no tags) of a track, with their places. */
  line(trackId: string, line: string): SpellToken[];
  /** Reported words (as written) of a whole text of a track. */
  words(trackId: string, text: string): string[];
  langOf(trackId: string): string | undefined;
}

export function makeSpellCheck(
  tracks: readonly Track[], edits: Record<string, string>, verdicts: SpellState['verdicts'],
  ignore: Record<string, string[]>, glossary: readonly GlossaryEntry[],
): SpellCheck | null {
  const langs = new Map<string, string>();
  for (const t of tracks) if (Object.keys(verdicts[baseLang(t.lang)] ?? {}).length) langs.set(t.id, t.lang);
  if (!langs.size) return null;
  const counts = new Map<string, Map<string, number>>();
  const ignored = new Map<string, Set<string>>();
  for (const t of tracks) {
    if (!langs.has(t.id)) continue;
    counts.set(t.id, keyCounts(textsOf(t, edits), t.lang));
    const l = baseLang(t.lang);
    if (!ignored.has(l)) {
      const set = new Set((ignore[l] ?? []).map((w) => w.toLocaleLowerCase(l)));
      // Names from the glossary are never typos.
      for (const e of glossary) for (const term of Object.values(e.terms)) for (const w of (term ?? '').split(/\s+/)) if (w) set.add(spellKey(w, t.lang));
      ignored.set(l, set);
    }
  }
  const isTypo = (trackId: string, key: string) => {
    const lang = langs.get(trackId);
    if (!lang) return false;
    const l = baseLang(lang);
    return verdicts[l]?.[key] === 'typo' && (counts.get(trackId)?.get(key) ?? 0) < MEANT_COUNT && !ignored.get(l)?.has(key);
  };
  const line = (trackId: string, text: string) => {
    const lang = langs.get(trackId);
    return lang ? spellTokens(text, lang).filter((tk) => isTypo(trackId, tk.key)) : [];
  };
  return {
    line,
    words: (trackId, text) => text.split('\n').flatMap((l) => line(trackId, plainText(l)).map((tk) => tk.word)),
    langOf: (trackId) => langs.get(trackId),
  };
}

/** The current check for components (null until some dictionary has judged the words). */
export function useSpellCheck(): SpellCheck | null {
  const verdicts = useSpelling((s) => s.verdicts);
  const tracks = useProject((s) => s.tracks);
  const edits = useProject((s) => s.edits);
  const ignore = useProject((s) => s.spellIgnore);
  const glossary = useProject((s) => s.glossary);
  return useMemo(() => makeSpellCheck(tracks, edits, verdicts, ignore, glossary), [tracks, edits, verdicts, ignore, glossary]);
}

/** The same check outside components (jobs). */
export function spellCheckNow(): SpellCheck | null {
  const s = useProject.getState();
  return makeSpellCheck(s.tracks, s.edits, useSpelling.getState().verdicts, s.spellIgnore, s.glossary);
}
