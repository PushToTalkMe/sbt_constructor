/**
 * Spelling dictionaries (Hunspell, from LibreOffice and other open projects, packaged by wooorm/dictionaries;
 * each keeps its own licence — they are downloaded, not shipped with the app).
 * Downloaded once on the user's request from jsDelivr and kept on the device (IndexedDB); after that spell checking
 * works offline. Nothing is sent anywhere: the texts are checked on the device.
 */

/** Our language code → npm package, its version and the download size in MB. */
export const DICTIONARIES: Readonly<Record<string, { pkg: string; version: string; mb: number }>> = {
  ru: { pkg: 'dictionary-ru', version: '3.0.0', mb: 3.5 },
  uk: { pkg: 'dictionary-uk', version: '4.0.0', mb: 8.7 },
  be: { pkg: 'dictionary-be', version: '1.0.0', mb: 1.7 },
  bg: { pkg: 'dictionary-bg', version: '2.0.0', mb: 1.6 },
  sr: { pkg: 'dictionary-sr', version: '4.0.0', mb: 4.2 },
  en: { pkg: 'dictionary-en', version: '4.0.0', mb: 0.6 },
  de: { pkg: 'dictionary-de', version: '3.0.0', mb: 1.1 },
  fr: { pkg: 'dictionary-fr', version: '3.0.0', mb: 1.4 },
  es: { pkg: 'dictionary-es', version: '4.0.0', mb: 0.9 },
  it: { pkg: 'dictionary-it', version: '2.0.0', mb: 1.4 },
  el: { pkg: 'dictionary-el', version: '4.0.0', mb: 18.5 },
  hu: { pkg: 'dictionary-hu', version: '3.0.0', mb: 3.8 },
  pt: { pkg: 'dictionary-pt', version: '4.0.0', mb: 5.5 },
  nl: { pkg: 'dictionary-nl', version: '2.0.0', mb: 2.4 },
  pl: { pkg: 'dictionary-pl', version: '2.0.0', mb: 5 },
  cs: { pkg: 'dictionary-cs', version: '4.0.0', mb: 3.6 },
  ro: { pkg: 'dictionary-ro', version: '3.0.0', mb: 2.2 },
  sv: { pkg: 'dictionary-sv', version: '4.0.0', mb: 2.3 },
  da: { pkg: 'dictionary-da', version: '6.0.0', mb: 3.6 },
  no: { pkg: 'dictionary-nb', version: '3.0.0', mb: 5.1 },
  hr: { pkg: 'dictionary-hr', version: '2.0.0', mb: 0.8 },
  tr: { pkg: 'dictionary-tr', version: '2.0.0', mb: 9.4 },
  // Persian: not here on purpose — see SPOKEN_WRITING in core/text/spelling.
  he:{ pkg: 'dictionary-he', version: '2.0.0', mb: 5.8 },
  ka: { pkg: 'dictionary-ka', version: '2.0.0', mb: 3.8 },
  hy: { pkg: 'dictionary-hy', version: '2.0.0', mb: 2.1 },
};

export const dictionaryFor = (lang: string) => DICTIONARIES[lang.split('-')[0]] ?? null;

const fileUrl = (d: { pkg: string; version: string }, file: 'aff' | 'dic') => `https://cdn.jsdelivr.net/npm/${d.pkg}@${d.version}/index.${file}`;

// ---------------------------------------------------------------- storage

const DB_NAME = 'subconstructor-spelling';
const STORE = 'files';
let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { db = null; reject(req.error); };
  });
  return db;
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then((d) => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(STORE, mode);
    const req = work(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? req.error);
    tx.onabort = () => reject(tx.error ?? new Error('storage aborted'));
  }));
}

const keyOf = (lang: string, file: 'aff' | 'dic') => { const d = dictionaryFor(lang)!; return `${d.pkg}@${d.version}/${file}`; };

/** The dictionary files when they are on the device. */
export async function storedDictionary(lang: string): Promise<{ aff: ArrayBuffer; dic: ArrayBuffer } | null> {
  if (!dictionaryFor(lang) || typeof indexedDB === 'undefined') return null;
  try {
    const [aff, dic] = await Promise.all([
      run<ArrayBuffer | undefined>('readonly', (s) => s.get(keyOf(lang, 'aff')) as IDBRequest<ArrayBuffer | undefined>),
      run<ArrayBuffer | undefined>('readonly', (s) => s.get(keyOf(lang, 'dic')) as IDBRequest<ArrayBuffer | undefined>),
    ]);
    return aff && dic ? { aff, dic } : null;
  } catch {
    return null;
  }
}

/** Downloads a dictionary (both files) and keeps it; `onProgress` gets 0…1. */
export async function downloadDictionary(lang: string, onProgress?: (share: number) => void): Promise<{ aff: ArrayBuffer; dic: ArrayBuffer }> {
  const d = dictionaryFor(lang);
  if (!d) throw new Error(`no dictionary for ${lang}`);
  const total = d.mb * 1024 * 1024;
  let got = 0;
  const fetchFile = async (file: 'aff' | 'dic') => {
    const res = await fetch(fileUrl(d, file));
    if (!res.ok || !res.body) throw new Error(`${res.status} ${res.statusText}`);
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      onProgress?.(Math.min(0.99, got / total));
    }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out.buffer;
  };
  const aff = await fetchFile('aff');
  const dic = await fetchFile('dic');
  await run('readwrite', (s) => s.put(aff, keyOf(lang, 'aff')));
  await run('readwrite', (s) => s.put(dic, keyOf(lang, 'dic')));
  onProgress?.(1);
  return { aff, dic };
}

export async function removeDictionary(lang: string): Promise<void> {
  await run('readwrite', (s) => s.delete(keyOf(lang, 'aff')));
  await run('readwrite', (s) => s.delete(keyOf(lang, 'dic')));
}
