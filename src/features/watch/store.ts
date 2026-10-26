/**
 * The video being watched and the viewing settings. Kept outside the screen, so going to the table to fix a line
 * and coming back finds the same video at the same moment. Nothing here changes the project or its files.
 */
import { create } from 'zustand';
import type { GridRow } from '@core/merge/grid';

export interface WatchState {
  /** Object URL of the open video: it plays straight from the disk, nothing is copied or uploaded. */
  url: string | null;
  /** The video itself (its built-in subtitles can be taken out). */
  file: File | null;
  name: string;
  size: number;
  /** Where the video was when the screen was left. */
  time: number;
  /** Seconds added to every subtitle time while watching (this video may be another release). */
  offset: number;
  /** Text size, 1 = the usual player size. */
  scale: number;
  /** 'all' — every language together, as the merged file; otherwise one track id, as its own file. */
  mode: string;
  /** Tracks switched off in the 'all' mode. */
  hidden: string[];
  open(file: File): void;
  close(): void;
  set(patch: Partial<Pick<WatchState, 'time' | 'offset' | 'scale' | 'mode' | 'hidden'>>): void;
}

export const useWatch = create<WatchState>((set, get) => ({
  url: null,
  file: null,
  name: '',
  size: 0,
  time: 0,
  offset: 0,
  scale: 1,
  mode: 'all',
  hidden: [],
  open(file) {
    const old = get().url;
    if (old) URL.revokeObjectURL(old);
    set({ url: URL.createObjectURL(file), file, name: file.name, size: file.size, time: 0 });
  },
  close() {
    const old = get().url;
    if (old) URL.revokeObjectURL(old);
    set({ url: null, file: null, name: '', size: 0, time: 0 });
  },
  set: (patch) => set(patch),
}));

/** Index of the last row that started at `time` or before (−1 before the first one). Rows are sorted by start. */
export function rowBefore(rows: readonly GridRow[], time: number): number {
  let lo = 0, hi = rows.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].start <= time) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/** Rows on screen at `time`: the last one that started, and earlier ones that have not ended yet. */
export function rowsAt(rows: readonly GridRow[], time: number): number[] {
  const last = rowBefore(rows, time);
  const out: number[] = [];
  for (let i = last; i >= 0 && i >= last - 3; i--) if (rows[i].end > time) out.unshift(i);
  return out;
}

/** Files a browser engine can usually play; others are offered too — the player says when it cannot. */
export const VIDEO_ACCEPT = 'video/*,.mp4,.m4v,.mkv,.webm,.mov,.avi,.ogv,.ts,.m2ts,.wmv';
export const isVideoFile = (f: File) => f.type.startsWith('video/') || /\.(mp4|m4v|mkv|webm|mov|avi|ogv|ts|m2ts|wmv)$/i.test(f.name);
