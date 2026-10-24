/**
 * The common grid: one row per reference cue plus rows for target cues that have no partner.
 * Every track is written on this grid, so all exported files share exactly the same timings.
 */
import type { TrackAlignment, Unit } from '../align/pair';
import type { Cue } from '../model/types';

export type RowStatus = 'ok' | 'split' | 'dispute' | 'refOnly' | 'own';

export interface GridRow {
  /** "r:<refId>" for reference rows, "o:<trackId>:<cueId>" for target-only rows. */
  key: string;
  start: number;
  end: number;
  ref?: Cue;
  /** Target track id → units shown in this row. */
  cells: Record<string, Unit[]>;
  status: RowStatus;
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

export type RowTiming = Readonly<Record<string, { start: number; end: number }>>;

/** The grid with times the user (or a quality fix) changed by hand. Rows stay sorted by start. */
export function withTiming(rows: readonly GridRow[], timing: RowTiming): GridRow[] {
  if (!rows.some((r) => timing[r.key])) return rows as GridRow[];
  return rows
    .map((r) => (timing[r.key] ? { ...r, start: timing[r.key].start, end: timing[r.key].end } : r))
    .sort((a, b) => a.start - b.start || (a.ref ? -1 : 1));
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
