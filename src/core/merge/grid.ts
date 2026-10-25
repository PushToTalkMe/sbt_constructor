/**
 * The common grid: one row per reference cue plus rows for target cues that have no partner.
 * Every track is written on this grid, so all exported files share exactly the same timings.
 */
import type { TrackAlignment, Unit } from '../align/pair';
import type { Cue } from '../model/types';
import { unitsText } from './export';

export type RowStatus = 'ok' | 'split' | 'dispute' | 'refOnly' | 'own';

export interface GridRow {
  /**
   * "r:<refId>" for reference rows, "o:<trackId>:<cueId>" for target-only rows;
   * the two halves of a row split in time get "~1" and "~2" appended.
   */
  key: string;
  start: number;
  end: number;
  ref?: Cue;
  /** Target track id → units shown in this row. */
  cells: Record<string, Unit[]>;
  status: RowStatus;
  /** Half of a split row: the text of every track in this half (instead of `ref` and `cells`). */
  parts?: Record<string, string>;
}

export interface GridTrack {
  trackId: string;
  alignment: TrackAlignment;
}

export function buildGrid(reference: readonly Cue[], tracks: readonly GridTrack[]): GridRow[] {
  const disputed = new Map(tracks.map((t) => [t.trackId, new Set(t.alignment.disputes.map((d) => d.cueId))]));
  const rows: GridRow[] = reference.map((ref) => {
    const cells: Record<string, Unit[]> = {};
    let any = false, split = false, dispute = false;
    for (const t of tracks) {
      const units = t.alignment.byRef.get(ref.id) ?? [];
      cells[t.trackId] = units;
      if (units.length) any = true;
      if (units.some((u) => u.line !== undefined)) split = true;
      if (units.some((u) => disputed.get(t.trackId)!.has(u.cueId))) dispute = true;
    }
    return { key: `r:${ref.id}`, start: ref.start, end: ref.end, ref, cells, status: dispute ? 'dispute' : split ? 'split' : any ? 'ok' : 'refOnly' };
  });
  for (const t of tracks) {
    for (const cue of t.alignment.own) {
      const cells: Record<string, Unit[]> = Object.fromEntries(tracks.map((x) => [x.trackId, [] as Unit[]]));
      cells[t.trackId] = [{ cueId: cue.id, text: cue.text, time: cue.start }];
      rows.push({ key: `o:${t.trackId}:${cue.id}`, start: cue.start, end: cue.end, cells, status: 'own' });
    }
  }
  rows.sort((a, b) => a.start - b.start || (a.ref ? -1 : 1));
  fitOwnRows(rows);
  return rows;
}

/** A row shown as two subtitles one after another: the moment of the cut and each track's text in both halves. */
export interface RowSplit {
  at: number;
  parts: Readonly<Record<string, readonly [string, string]>>;
}

export interface RowTime {
  start: number;
  end: number;
  split?: RowSplit;
}

export type RowTiming = Readonly<Record<string, RowTime>>;

/** Pause between the two halves of a split row (two frames). */
export const SPLIT_GAP = 0.08;
const PART_RE = /~[12]$/;

/** The row a half was cut from ("r:12~2" → "r:12"); null for a whole row. */
export const splitParent = (key: string): string | null => (PART_RE.test(key) ? key.slice(0, -2) : null);
/** The original grid row of a half, however many times it was cut ("r:12~1~2" → "r:12"). */
export const splitRoot = (key: string): string => key.replace(/(~[12])+$/, '');

/** Text of a track in a row before the user's edits. */
export function baseText(row: GridRow, trackId: string, referenceId: string | null): string {
  if (row.parts) return row.parts[trackId] ?? '';
  if (trackId === referenceId) return row.ref?.text ?? '';
  return unitsText(row.cells[trackId] ?? []);
}

/** One half of a split row; its own key, times and texts. */
function splitHalf(row: GridRow, n: 0 | 1, start: number, end: number, split: RowSplit): GridRow {
  const parts = Object.fromEntries(Object.entries(split.parts).map(([id, p]) => [id, p[n]]));
  const cells = Object.fromEntries(Object.entries(row.cells).map(([id, units]) => {
    const unit = n === 0 ? units[0] : units[units.length - 1];
    return [id, parts[id] && unit ? [{ cueId: unit.cueId, text: parts[id], time: start }] : []];
  }));
  return { ...row, key: `${row.key}~${n + 1}`, start, end, cells, parts };
}

/**
 * The grid with times the user (or a quality fix) changed by hand, and rows split in two shown as two rows.
 * Rows stay sorted by start.
 */
export function withTiming(rows: readonly GridRow[], timing: RowTiming): GridRow[] {
  if (!rows.some((r) => timing[r.key])) return rows as GridRow[];
  const out: GridRow[] = [];
  const add = (row: GridRow, depth: number) => {
    const t = timing[row.key];
    const timed = t ? { ...row, start: t.start, end: t.end } : row;
    const split = t?.split;
    if (!split || depth > 4) { out.push(timed); return; }
    add(splitHalf(timed, 0, timed.start, split.at - SPLIT_GAP / 2, split), depth + 1);
    add(splitHalf(timed, 1, split.at + SPLIT_GAP / 2, timed.end, split), depth + 1);
  };
  for (const row of rows) add(row, 0);
  return out.sort((a, b) => a.start - b.start || (a.ref ? -1 : 1));
}

/** Target-only rows must not cover reference rows: trim them into the free space around them. */
function fitOwnRows(rows: GridRow[]): void {
  const GAP = 0.04;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.ref) continue;
    let prevEnd = -Infinity, nextStart = Infinity;
    for (let j = i - 1; j >= 0; j--) if (rows[j].ref) { prevEnd = rows[j].end; break; }
    for (let j = i + 1; j < rows.length; j++) if (rows[j].ref) { nextStart = rows[j].start; break; }
    const start = Math.max(row.start, prevEnd + GAP), end = Math.min(row.end, nextStart - GAP);
    if (end - start >= 0.5) { row.start = start; row.end = end; }
  }
}
