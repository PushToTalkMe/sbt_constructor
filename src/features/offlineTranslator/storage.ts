/**
 * Downloaded model files, kept on the device in IndexedDB (works the same in browsers, WebView2 and Android WebView).
 * Key = sha256 of the file, value = its bytes.
 */
const DB_NAME = 'subconstructor-translator';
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

export const readFile = (hash: string) => run<ArrayBuffer | undefined>('readonly', (s) => s.get(hash) as IDBRequest<ArrayBuffer | undefined>);
export const writeFile = (hash: string, bytes: ArrayBuffer) => run('readwrite', (s) => s.put(bytes, hash));
export const deleteFile = (hash: string) => run('readwrite', (s) => s.delete(hash));
export const storedHashes = async () => new Set((await run('readonly', (s) => s.getAllKeys())).map(String));
