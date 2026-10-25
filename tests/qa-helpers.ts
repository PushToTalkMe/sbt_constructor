import { baseText, withTiming, type GridRow, type RowTime } from '../src/core/merge/grid';
import type { FixSet } from '../src/core/quality/check';

/** textOf without edits: the reference text from the row, other tracks from their units. */
export function makeTextOfPlain(referenceId: string, edits: Record<string, string> = {}) {
  return (row: GridRow, trackId: string): string => edits[`${trackId}|${row.key}`] ?? baseText(row, trackId, referenceId);
}

/** Applies a set of quality fixes the way the project store does: text edits, times and splits. */
export function applyFixSet(grid: readonly GridRow[], edits: Record<string, string>, timing: Record<string, RowTime>, fixes: FixSet): void {
  for (const f of fixes.texts) edits[`${f.trackId}|${f.rowKey}`] = f.text;
  for (const f of fixes.timing) timing[f.rowKey] = { ...timing[f.rowKey], start: f.start, end: f.end };
  const rows = new Map(withTiming(grid, timing).map((r) => [r.key, r]));
  for (const f of fixes.splits) {
    const row = rows.get(f.rowKey)!;
    timing[f.rowKey] = { start: row.start, end: row.end, split: { at: f.at, parts: f.parts } };
  }
}
