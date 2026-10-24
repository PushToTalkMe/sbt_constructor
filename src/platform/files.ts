/**
 * File access that works the same in a browser, the Windows app and the Android app.
 * Reading: <input type="file"> / drag-and-drop everywhere.
 * Saving: browser download; in the Windows app one "Choose folder" dialog for all files (or "Save as" for one);
 * on Android a system "Save" dialog per file.
 */

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

export const SUBTITLE_ACCEPT = '.srt,.vtt,.txt,.sub,text/plain';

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
