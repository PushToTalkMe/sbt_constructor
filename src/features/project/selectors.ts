/** Read helpers shared by the screens. */
import { useMemo } from 'react';
import { unitsText } from '@core/merge/export';
import { withTiming, type GridRow } from '@core/merge/grid';
import type { Track } from '@core/model/types';
import { isNonDialogue } from '@core/sync/dialogue';
import { useProject } from './store';

export const editKey = (trackId: string, rowKey: string) => `${trackId}|${rowKey}`;

/** Grid rows as they will be exported: the alignment result with hand-made timing changes. */
export function useRows(): GridRow[] {
  const run = useProject((s) => s.run);
  const timing = useProject((s) => s.timing);
  return useMemo(() => withTiming(run?.grid ?? [], timing), [run, timing]);
}

/** Text of every track in a row with the user's edits — memoised for the current edits. */
export function useTextOf() {
  const referenceId = useProject((s) => s.referenceId);
  const edits = useProject((s) => s.edits);
  return useMemo(() => makeTextOf(referenceId, edits), [referenceId, edits]);
}

/** Tracks in display order: reference first, then the others as loaded. */
export function useOrderedTracks(): { reference: Track | null; targets: Track[] } {
  const tracks = useProject((s) => s.tracks);
  const referenceId = useProject((s) => s.referenceId);
  return { reference: tracks.find((t) => t.id === referenceId) ?? null, targets: tracks.filter((t) => t.id !== referenceId) };
}

/** Colour index: 1 for the reference, 2–4 for the other tracks. */
export function colorIndex(tracks: readonly Track[], referenceId: string | null, trackId: string): number {
  if (trackId === referenceId) return 1;
  return 2 + tracks.filter((t) => t.id !== referenceId).findIndex((t) => t.id === trackId);
}

/** Row for the preview when nothing is selected: the first one where every language has a spoken line. */
export function defaultPreviewRow(rows: readonly GridRow[], trackIds: readonly string[], textOf: (row: GridRow, trackId: string) => string): GridRow | null {
  return rows.find((r) => trackIds.every((id) => { const text = textOf(r, id).trim(); return text && !isNonDialogue(text); }))
    ?? rows.find((r) => trackIds.every((id) => textOf(r, id).trim()))
    ?? rows[0]
    ?? null;
}

/** Text of a track in a grid row, with the user's edits applied. */
export function makeTextOf(referenceId: string | null, edits: Record<string, string>) {
  return (row: GridRow, trackId: string): string => {
    const edited = edits[editKey(trackId, row.key)];
    if (edited !== undefined) return edited;
    if (trackId === referenceId) return row.ref?.text ?? '';
    return unitsText(row.cells[trackId] ?? []);
  };
}
