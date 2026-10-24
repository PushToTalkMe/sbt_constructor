/**
 * Translation for the hover tooltip, into the reference track's language.
 * Engines in order: the built-in offline translator when its models are on the device, the browser's own translator
 * when its language pack is there, the local model from the "Translate" screen. When none is ready, the tooltip
 * offers to download the offline models (or the browser's pack). Answers are cached for the session.
 */
import { create } from 'zustand';
import { plainText } from '@core/text/layout';
import { translateTasks } from '@core/translate/batch';
import { downloadModels, routeStatus, translateSubtitlesOffline } from '@features/offlineTranslator/engine';
import { useProject } from '@features/project/store';
import { chat, useLlm, usesModelServer } from '@features/translate/providers';
import { browserAvailability, browserTranslator } from '@platform/browserTranslator';

export type Engine = 'offline' | 'browser' | 'model';

export type HoverResult =
  | { kind: 'done'; text: string; engine: Engine }
  /** Can be translated after a one-time download: the offline models (size known) or the browser's language pack. */
  | { kind: 'needsDownload'; source: 'offline'; bytes: number }
  | { kind: 'needsDownload'; source: 'browser' }
  /** No engine for this pair on this device. */
  | { kind: 'none' };

const cache = new Map<string, { text: string; engine: Engine }>();

export const sameLanguage = (a: string, b: string) => a.split('-')[0] === b.split('-')[0];

const modelChosen = () => usesModelServer(useLlm.getState());

async function viaModel(text: string, from: string, to: string, signal: AbortSignal): Promise<string> {
  const llm = useLlm.getState();
  const result = await translateTasks([{ key: 'hover', text, context: [] }], (m, s) => chat(llm, m, s ?? signal), {
    from, to, glossary: useProject.getState().glossary, maxLine: 1000, signal,
  });
  if (!result.lines.length) throw new Error('empty answer');
  return result.lines[0].text;
}

export async function hoverTranslate(text: string, from: string, to: string, signal: AbortSignal): Promise<HoverResult> {
  const key = `${from}>${to}|${plainText(text).trim()}`;
  const hit = cache.get(key);
  if (hit) return { kind: 'done', ...hit };
  const done = (out: string, engine: Engine): HoverResult => {
    cache.set(key, { text: out, engine });
    return { kind: 'done', text: out, engine };
  };
  // The catalog may be unreachable offline before its first download — then this engine just does not count.
  const offline = await routeStatus(from, to).catch(() => null);
  if (offline?.supported && !offline.missing.length) return done((await translateSubtitlesOffline([text], from, to))[0], 'offline');
  signal.throwIfAborted();
  const browser = await browserAvailability(from, to);
  if (browser === 'available') {
    const translator = await browserTranslator(from, to);
    return done(await translator.translate(plainText(text).trim(), { signal }), 'browser');
  }
  if (modelChosen()) {
    try {
      return done(await viaModel(text, from, to, signal), 'model');
    } catch (error) {
      if (signal.aborted || (!offline?.supported && browser !== 'downloadable' && browser !== 'downloading')) throw error;
    }
  }
  if (offline?.supported) return { kind: 'needsDownload', source: 'offline', bytes: offline.bytes };
  if (browser === 'downloadable' || browser === 'downloading') return { kind: 'needsDownload', source: 'browser' };
  return { kind: 'none' };
}

/** One-time download for the pair. The browser's pack must be requested from a click. */
export async function downloadFor(from: string, to: string, source: 'offline' | 'browser', onProgress: (share: number) => void): Promise<void> {
  if (source === 'offline') await downloadModels((await routeStatus(from, to)).missing, onProgress);
  else await browserTranslator(from, to, onProgress);
}

// ---------------------------------------------------------------- settings

interface HoverSettings {
  enabled: boolean;
  setEnabled(enabled: boolean): void;
}

const KEY = 'subconstructor.hoverTranslate';
const initial = () => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } };

export const useHoverSettings = create<HoverSettings>((set) => ({
  enabled: initial(),
  setEnabled(enabled) {
    try { localStorage.setItem(KEY, enabled ? 'on' : 'off'); } catch { /* ignore */ }
    set({ enabled });
  },
}));
