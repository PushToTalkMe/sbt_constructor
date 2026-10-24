import { unitsText } from '../src/core/merge/export';
import type { GridRow } from '../src/core/merge/grid';

/** textOf without edits: the reference text from the row, other tracks from their units. */
export function makeTextOfPlain(referenceId: string, edits: Record<string, string> = {}) {
  return (row: GridRow, trackId: string): string => {
    const edited = edits[`${trackId}|${row.key}`];
    if (edited !== undefined) return edited;
    return trackId === referenceId ? row.ref?.text ?? '' : unitsText(row.cells[trackId] ?? []);
  };
}
