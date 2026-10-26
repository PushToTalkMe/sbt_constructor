/**
 * Where a film lies on the disk. A video opened in the page is a File without a path, while FFmpeg needs the path:
 * the user points at the film once, and the same film (name and size) is found again without asking.
 */
import { fileSize, pickFilmPath } from '@platform/videoTools';

const KEY = 'subconstructor.filmPaths';
const keyOf = (name: string, size: number) => `${name.toLowerCase()}|${size}`;

function load(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>; } catch { return {}; }
}

export function rememberFilmPath(path: string, size: number): void {
  const name = path.split(/[\\/]/).pop() ?? path;
  const all = load();
  all[keyOf(name, size)] = path;
  // A handful of recent films is enough.
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 30))) delete all[k];
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
}

/** The known path of this film, if it is still there with the same size. */
export async function knownFilmPath(name: string, size: number): Promise<string | null> {
  const path = load()[keyOf(name, size)];
  if (!path) return null;
  return (await fileSize(path).catch(() => null)) === size ? path : null;
}

/**
 * The path of the film being watched: known, or asked once in the system dialog. Resolves with null when the user
 * cancels, with 'other' when the chosen file is not the same film (different size).
 */
export async function filmPathFor(file: { name: string; size: number }, title: string): Promise<string | null | 'other'> {
  const known = await knownFilmPath(file.name, file.size);
  if (known) return known;
  const path = await pickFilmPath(title);
  if (!path) return null;
  const size = await fileSize(path).catch(() => null);
  if (size !== file.size) return 'other';
  rememberFilmPath(path, size);
  return path;
}
