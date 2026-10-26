/**
 * File access that works the same in a browser, the Windows app and the Android app.
 * Reading: <input type="file"> / drag-and-drop everywhere.
 * Saving: browser download; in the Windows app one "Choose folder" dialog for all files (or "Save as" for one);
 * on Android a system "Save" dialog per file.
 */

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
/** The Windows app (not the browser, not the phone): it can run programs such as FFmpeg. */
export const isDesktopApp = isTauri && !isAndroid;

export const SUBTITLE_ACCEPT = '.srt,.vtt,.ass,.ssa,.txt,.sub,text/plain';

export async function readFileBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** Opens the system file picker; resolves with the chosen files (empty when cancelled). */
export function pickFiles(accept = SUBTITLE_ACCEPT, multiple = true): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true });
    input.click();
  });
}

export interface SaveItem {
  name: string;
  bytes: Uint8Array;
  mime: string;
}

export type SaveResult =
  | { kind: 'saved'; count: number; where: string }
  | { kind: 'downloaded'; count: number }
  | { kind: 'cancelled' };

/** Browser download of one file. */
function download({ name, bytes, mime }: SaveItem): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const extension = (name: string) => /\.([^.]+)$/.exec(name)?.[1] ?? '';

/** The folder of the last save on this device: the next dialog opens there. */
const DIR_KEY = 'subconstructor.saveDir';
const lastDir = () => { try { return localStorage.getItem(DIR_KEY) ?? undefined; } catch { return undefined; } };
const rememberDir = (dir: string) => { try { localStorage.setItem(DIR_KEY, dir); } catch { /* storage unavailable */ } };

/** Saves files the way the platform expects. `title` is shown in the native dialog. */
export async function saveFiles(items: readonly SaveItem[], title?: string): Promise<SaveResult> {
  if (!items.length) return { kind: 'cancelled' };
  if (!isTauri) {
    items.forEach(download);
    return { kind: 'downloaded', count: items.length };
  }
  const [{ open, save }, { writeFile }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')]);

  if (isAndroid) {
    // Android has no folder picker for apps; every file gets its own system "Save" dialog.
    let saved = 0;
    for (const item of items) {
      const uri = await save({ defaultPath: item.name, title });
      if (!uri) break;
      await writeFile(uri, item.bytes);
      saved++;
    }
    return saved ? { kind: 'saved', count: saved, where: '' } : { kind: 'cancelled' };
  }

  const { dirname, join } = await import('@tauri-apps/api/path');
  const startDir = lastDir();
  if (items.length === 1) {
    const [item] = items;
    const ext = extension(item.name);
    const path = await save({
      defaultPath: startDir ? await join(startDir, item.name) : item.name,
      title,
      filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined,
    });
    if (!path) return { kind: 'cancelled' };
    await writeFile(path, item.bytes);
    rememberDir(await dirname(path));
    return { kind: 'saved', count: 1, where: path };
  }

  const dir = await open({ directory: true, title, canCreateDirectories: true, defaultPath: startDir });
  if (typeof dir !== 'string') return { kind: 'cancelled' };
  for (const item of items) await writeFile(await join(dir, item.name), item.bytes);
  rememberDir(dir);
  return { kind: 'saved', count: items.length, where: dir };
}

// ---------------------------------------------------------------- one document saved again and again (a project)

/** The browser's file pickers (Chrome, Edge on a desktop): a file chosen once can be written again without asking. */
interface FileHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }>;
}
type PickerTypes = Array<{ description: string; accept: Record<string, string[]> }>;
interface PickerWindow {
  showSaveFilePicker?(o: { suggestedName: string; types: PickerTypes }): Promise<FileHandle>;
  showOpenFilePicker?(o: { types: PickerTypes; multiple: false }): Promise<FileHandle[]>;
}
const pickers = () => (isTauri ? {} : (window as unknown as PickerWindow));

/** Where a document lives, to save it there again: a path in the app, a handle in the browser. */
export interface DocumentPlace {
  name: string;
  path?: string;
  handle?: FileHandle;
}

export type DocumentSave = { kind: 'saved'; place: DocumentPlace } | { kind: 'downloaded'; place: DocumentPlace } | { kind: 'cancelled' };

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
const baseOf = (path: string) => path.split(/[\\/]/).pop() || path;

/**
 * Saves one document. With a known place and `ask` false it is written over without a dialog (the Windows app,
 * Chrome/Edge); otherwise a "Save as" dialog asks where. Other browsers download it.
 */
export async function saveDocument(item: SaveItem, place: DocumentPlace | null, ask: boolean, filter: { name: string; ext: string }): Promise<DocumentSave> {
  if (isTauri) {
    const [{ save }, { writeFile }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')]);
    if (!ask && place?.path) {
      try {
        await writeFile(place.path, item.bytes);
        return { kind: 'saved', place };
      } catch { /* the file was moved, or the app was restarted and may not write there without asking */ }
    }
    let defaultPath = place?.path ?? item.name;
    if (!isAndroid && !place?.path) {
      const startDir = lastDir();
      if (startDir) defaultPath = await (await import('@tauri-apps/api/path')).join(startDir, item.name);
    }
    const path = await save({ defaultPath, filters: isAndroid ? undefined : [{ name: filter.name, extensions: [filter.ext] }] });
    if (!path) return { kind: 'cancelled' };
    await writeFile(path, item.bytes);
    if (!isAndroid) rememberDir(await (await import('@tauri-apps/api/path')).dirname(path));
    return { kind: 'saved', place: { name: isAndroid ? item.name : baseOf(path), path } };
  }
  const w = pickers();
  if (w.showSaveFilePicker) {
    try {
      const handle = !ask && place?.handle ? place.handle
        : await w.showSaveFilePicker({ suggestedName: place?.name ?? item.name, types: [{ description: filter.name, accept: { [item.mime]: [`.${filter.ext}`] } }] });
      const out = await handle.createWritable();
      await out.write(item.bytes as BlobPart);
      await out.close();
      return { kind: 'saved', place: { name: handle.name, handle } };
    } catch (e) {
      if (isAbort(e)) return { kind: 'cancelled' };
      // Permission refused or the picker failed: fall back to a download.
    }
  }
  download(item);
  return { kind: 'downloaded', place: { name: item.name } };
}

/** Opens one document; in the Windows app and in Chrome/Edge its place is kept, to save over it later. */
export async function openDocument(filter: { name: string; ext: string; accept: string }): Promise<{ bytes: Uint8Array; place: DocumentPlace } | null> {
  if (isTauri && !isAndroid) {
    const [{ open }, { readFile }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')]);
    const path = await open({ multiple: false, directory: false, defaultPath: lastDir(), filters: [{ name: filter.name, extensions: [filter.ext] }] });
    if (typeof path !== 'string') return null;
    return { bytes: await readFile(path), place: { name: baseOf(path), path } };
  }
  const w = pickers();
  if (w.showOpenFilePicker) {
    try {
      const [handle] = await w.showOpenFilePicker({ multiple: false, types: [{ description: filter.name, accept: { 'application/json': [`.${filter.ext}`] } }] });
      const file = await handle.getFile();
      return { bytes: await readFileBytes(file), place: { name: file.name, handle } };
    } catch (e) {
      if (isAbort(e)) return null;
    }
  }
  const [file] = await pickFiles(filter.accept, false);
  return file ? { bytes: await readFileBytes(file), place: { name: file.name } } : null;
}
