/**
 * The built-in offline translator: Mozilla's bergamot-translator (WebAssembly, in a worker, served from /bergamot/)
 * with Firefox Translations models. Models are downloaded from Mozilla on demand, checked against their sha256 and
 * kept on the device; after that translation works without internet. Pairs without English go through English.
 */
import { create } from 'zustand';
import {
  directionKey, offlineRoute, pickModels, OFFLINE_LANGS,
  type CatalogRecord, type DirectionModel, type ModelFile, type ModelFileType, type OfflineCatalog,
} from '@core/translate/offlineCatalog';
import { plainText, rewrap, speakerParts, visibleLength } from '@core/text/layout';
import type { BatchOptions, BatchResult, TranslatedLine, TranslateTask } from '@core/translate/batch';
import { isTauri } from '@platform/files';
import { httpFetch } from '@platform/http';
import { deleteFile, readFile, storedHashes, writeFile } from './storage';

const CATALOG_URL = 'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records';
const CDN = 'https://firefox-settings-attachments.cdn.mozilla.net/';
const CATALOG_KEY = 'subconstructor.translator.catalog';
const CATALOG_TTL = 7 * 24 * 3600 * 1000;

// ---------------------------------------------------------------- catalog

let catalogPromise: Promise<OfflineCatalog> | null = null;

/** Which model to take for every direction; the list is refreshed weekly and the old one is used offline. */
export function loadCatalog(): Promise<OfflineCatalog> {
  catalogPromise ??= (async () => {
    type Cached = { at: number; catalog: OfflineCatalog } | null;
    let cached: Cached = null;
    try { cached = JSON.parse(localStorage.getItem(CATALOG_KEY) ?? 'null') as Cached; } catch { /* no cache */ }
    if (cached && Date.now() - cached.at < CATALOG_TTL) return cached.catalog;
    try {
      const res = await httpFetch(CATALOG_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const catalog = pickModels(((await res.json()) as { data: CatalogRecord[] }).data);
      try { localStorage.setItem(CATALOG_KEY, JSON.stringify({ at: Date.now(), catalog })); } catch { /* storage full */ }
      return catalog;
    } catch (error) {
      if (cached) return cached.catalog;
      catalogPromise = null;
      throw error;
    }
  })();
  return catalogPromise;
}

export interface RouteStatus {
  /** Both languages are offered by the offline translator. */
  supported: boolean;
  models: DirectionModel[];
  /** Models still to download for this pair, and their size in bytes. */
  missing: DirectionModel[];
  bytes: number;
}

export async function routeStatus(from: string, to: string): Promise<RouteStatus> {
  const route = offlineRoute(from, to);
  if (!route) return { supported: false, models: [], missing: [], bytes: 0 };
  const catalog = await loadCatalog();
  const models = route.map(([a, b]) => catalog[directionKey(a, b)]);
  if (models.some((m) => !m)) return { supported: false, models: [], missing: [], bytes: 0 };
  const stored = await storedHashes();
  const missing = models.filter((m) => m.files.some((f) => !stored.has(f.hash)));
  const bytes = missing.flatMap((m) => m.files).filter((f) => !stored.has(f.hash)).reduce((n, f) => n + f.size, 0);
  return { supported: true, models, missing, bytes };
}

// ---------------------------------------------------------------- downloads

/** In the apps files come straight from the CDN (through Rust); a browser page goes through the site's proxy path. */
const fileUrl = (location: string) => (isTauri ? CDN + location : new URL(`mozilla-models/${location}`, document.baseURI).href);

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** How the apps introduce themselves to Mozilla's CDN (a browser page cannot set it — its proxy does). */
const APP_AGENT = 'SubConstructor/0.1 (offline subtitle translator)';

async function downloadFile(file: ModelFile, onBytes: (n: number) => void): Promise<ArrayBuffer> {
  const res = await httpFetch(fileUrl(file.location), isTauri ? { headers: { 'User-Agent': APP_AGENT } } : undefined);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${file.name}`);
  const bytes = new Uint8Array(file.size);
  let got = 0;
  const reader = res.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (got + value.length > bytes.length) throw new Error(`unexpected size: ${file.name}`);
      bytes.set(value, got);
      got += value.length;
      onBytes(value.length);
    }
  } else {
    const all = new Uint8Array(await res.arrayBuffer());
    bytes.set(all.subarray(0, bytes.length));
    got = all.length;
    onBytes(all.length);
  }
  if (got !== file.size) throw new Error(`incomplete download: ${file.name}`);
  // crypto.subtle exists in secure contexts only (not on a plain-http LAN address) — then the size check has to do.
  if (crypto.subtle && hex(await crypto.subtle.digest('SHA-256', bytes)) !== file.hash) throw new Error(`damaged download: ${file.name}`);
  return bytes.buffer;
}

/** Downloads what is missing of the given models; `onProgress` gets 0…1 over all of them. */
export async function downloadModels(models: readonly DirectionModel[], onProgress?: (share: number) => void): Promise<void> {
  // Ask the browser not to evict the models when the disk runs low (they would have to be downloaded again).
  await navigator.storage?.persist?.().catch(() => false);
  const stored = await storedHashes();
  const files = models.flatMap((m) => m.files).filter((f) => !stored.has(f.hash));
  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  let done = 0;
  for (const f of files) {
    const bytes = await downloadFile(f, (n) => { done += n; onProgress?.(done / total); });
    await writeFile(f.hash, bytes);
  }
  onProgress?.(1);
  await useOffline.getState().refresh();
}

/** Removes a downloaded direction ("fa>en") from the device. */
export async function removeDirection(key: string): Promise<void> {
  const model = (await loadCatalog())[key];
  if (!model) return;
  if (loaded.has(key) && worker) await call('freeTranslationModel', [{ from: model.from, to: model.to }]).catch(() => undefined);
  loaded.delete(key);
  for (const f of model.files) await deleteFile(f.hash);
  await useOffline.getState().refresh();
}

// ---------------------------------------------------------------- engine (worker)

let worker: Worker | null = null;
let ready: Promise<unknown> | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const loaded = new Map<string, Promise<void>>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('bergamot/translator-worker.js', document.baseURI));
    worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: { name?: string; message?: string } }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(Object.assign(new Error(e.data.error.message ?? 'translator error'), { name: e.data.error.name ?? 'Error' }));
      else p.resolve(e.data.result);
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'translator failed to start'));
      pending.clear();
      worker = null;
      ready = null;
      loaded.clear();
    };
  }
  return worker;
}

function call<T>(name: string, args: unknown[], transfer: Transferable[] = []): Promise<T> {
  const w = getWorker();
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    w.postMessage({ id, name, args }, transfer);
  });
}

function ensureLoaded(m: DirectionModel): Promise<void> {
  const key = directionKey(m.from, m.to);
  let p = loaded.get(key);
  if (!p) {
    p = (async () => {
      ready ??= call('initialize', [{ cacheSize: 0 }]);
      await ready;
      const read = async (type: ModelFileType) => {
        const f = m.files.find((x) => x.type === type);
        if (!f) return undefined;
        const bytes = await readFile(f.hash);
        if (!bytes) throw new Error(`model file missing: ${f.name}`);
        return bytes;
      };
      const model = (await read('model'))!, shortlist = (await read('lex'))!;
      const vocab = await read('vocab');
      const vocabs = vocab ? [vocab] : [(await read('srcvocab'))!, (await read('trgvocab'))!];
      await call('loadTranslationModel', [{ from: m.from, to: m.to }, { model, shortlist, vocabs }], [model, shortlist, ...vocabs]);
    })();
    p.catch(() => loaded.delete(key));
    loaded.set(key, p);
  }
  return p;
}

/** Translates plain texts; the models of the pair must be downloaded (see `routeStatus`). */
export async function translateOffline(texts: readonly string[], from: string, to: string): Promise<string[]> {
  const status = await routeStatus(from, to);
  if (!status.supported) throw new Error(`no offline model for ${from} → ${to}`);
  if (status.missing.length) throw new Error('models are not downloaded');
  if (!status.models.length || !texts.length) return [...texts];
  for (const m of status.models) await ensureLoaded(m);
  const result = await call<Array<{ target: { text: string } }>>('translate', [{
    models: status.models.map((m) => ({ from: m.from, to: m.to })),
    texts: texts.map((text) => ({ text, html: false })),
  }]);
  return result.map((r) => r.target.text);
}

/**
 * Subtitles in, subtitles out: speakers are translated separately and keep their own lines, a sentence broken over
 * two lines is translated whole; italics and other tags are dropped (the engine works on plain text).
 */
export async function translateSubtitlesOffline(texts: readonly string[], from: string, to: string): Promise<string[]> {
  const parts = texts.map((t) => speakerParts(plainText(t)).map((p) => {
    // A speaker dash at the start, or at the end of right-to-left lines typed in visual order.
    const lead = /^[-–—]\s*/.exec(p)?.[0] ?? '';
    let body = p.slice(lead.length);
    const trail = /\s*[-–—]$/.exec(body)?.[0] ?? '';
    if (trail) body = body.slice(0, -trail.length);
    return { dash: lead || trail ? '- ' : '', text: body };
  }));
  const flat = parts.flat();
  const out = await translateOffline(flat.map((p) => p.text), from, to);
  let i = 0;
  return parts.map((list) => list.map((p) => `${p.dash}${out[i++]}`).join('\n'));
}

/**
 * Translation jobs (missing lines, whole tracks) with the built-in translator: same task/result shapes as the model path.
 * Missing models are downloaded first (`onDownload` reports 0…1).
 */
export async function translateTasksOffline(
  tasks: readonly TranslateTask[],
  o: { from: string; to: string; maxLine?: number; signal?: AbortSignal; onBatch?: BatchOptions['onBatch']; onDownload?: (share: number) => void },
): Promise<BatchResult> {
  const status = await routeStatus(o.from, o.to);
  if (!status.supported) throw new Error(`no offline model for ${o.from} → ${o.to}`);
  if (status.missing.length) await downloadModels(status.missing, o.onDownload);
  const size = 20;
  const lines: TranslatedLine[] = [];
  for (let i = 0; i < tasks.length; i += size) {
    o.signal?.throwIfAborted();
    const batch = tasks.slice(i, i + size);
    const out = await translateSubtitlesOffline(batch.map((t) => t.text), o.from, o.to);
    const fresh = batch.map((t, j) => {
      const text = out[j];
      const tooLong = o.maxLine && (text.split('\n').length > 2 || text.split('\n').some((l) => visibleLength(l) > o.maxLine!));
      return { key: t.key, text: tooLong ? rewrap(text, o.maxLine!) ?? text : text };
    });
    lines.push(...fresh);
    o.onBatch?.(fresh, Math.min(i + size, tasks.length), tasks.length);
  }
  return { lines, failed: [] };
}

// ---------------------------------------------------------------- status for the UI

interface OfflineState {
  /** Directions fully on the device ("fa>en"). */
  installed: Set<string>;
  catalog: OfflineCatalog | null;
  error: string | null;
  refresh(): Promise<void>;
}

export const useOffline = create<OfflineState>((set) => ({
  installed: new Set(),
  catalog: null,
  error: null,
  async refresh() {
    try {
      const [catalog, stored] = await Promise.all([loadCatalog(), storedHashes()]);
      const installed = new Set(Object.entries(catalog).filter(([, m]) => m.files.every((f) => stored.has(f.hash))).map(([k]) => k));
      set({ catalog, installed, error: null });
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) });
    }
  },
}));

export { OFFLINE_LANGS };
