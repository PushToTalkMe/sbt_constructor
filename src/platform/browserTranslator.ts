/**
 * The browser's own on-device translator (Translator API in Chrome / Edge / WebView2 on desktop).
 * Language packs are downloaded once by the browser; after that it works offline.
 * Not available everywhere (e.g. Android WebView) — callers fall back to the local model.
 */

type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available';

interface TranslatorInstance {
  translate(text: string, options?: { signal?: AbortSignal }): Promise<string>;
}

interface TranslatorApi {
  availability(o: { sourceLanguage: string; targetLanguage: string }): Promise<Availability>;
  create(o: {
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
    monitor?: (m: EventTarget) => void;
  }): Promise<TranslatorInstance>;
}

const api = (): TranslatorApi | undefined => (globalThis as { Translator?: TranslatorApi }).Translator;

export const hasBrowserTranslator = () => !!api();

/** Our language codes → the ones the API expects. */
const apiLang = (lang: string) => (lang === 'zh-Hans' ? 'zh' : lang === 'zh-Hant' ? 'zh-Hant' : lang.split('-')[0]);

export type BrowserAvailability = Availability | 'none';

export async function browserAvailability(from: string, to: string): Promise<BrowserAvailability> {
  const t = api();
  if (!t) return 'none';
  try {
    return await t.availability({ sourceLanguage: apiLang(from), targetLanguage: apiLang(to) });
  } catch {
    return 'unavailable';
  }
}

const instances = new Map<string, Promise<TranslatorInstance>>();

/**
 * A translator for the pair. When the language pack still has to be downloaded the browser requires
 * a click (user activation), so call it from a click handler in that case; `onProgress` gets 0…1.
 */
export function browserTranslator(from: string, to: string, onProgress?: (share: number) => void): Promise<TranslatorInstance> {
  const key = `${apiLang(from)}>${apiLang(to)}`;
  let p = instances.get(key);
  if (!p) {
    p = api()!.create({
      sourceLanguage: apiLang(from),
      targetLanguage: apiLang(to),
      monitor: (m) => m.addEventListener('downloadprogress', (e) => onProgress?.((e as ProgressEvent).loaded)),
    });
    p.catch(() => instances.delete(key)); // a failed or refused download can be tried again
    instances.set(key, p);
  }
  return p;
}
