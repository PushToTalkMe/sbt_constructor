import { isRemovableCause, type Cause } from '@core/align/causes';
import { formatShortTime } from '@core/formats';
import type { GridRow } from '@core/merge/grid';
import type { RunOutput } from '@core/project';
import type { Translate } from '@shared/i18n';

/** Causes of mismatch as they are marked in the table. */
export interface RowCauses {
  /** Track id → title of the cause its cue in this row belongs to (ads, a stretch without a pair). */
  cells: Record<string, string>;
  /** Jumps and drifts that start at this row. */
  breaks: string[];
}

/** Key of a cause in the side panel and in `CauseMap.rowsOf`: track id and its position in that track's list. */
export const causeKey = (trackId: string, index: number) => `${trackId}#${index}`;

export interface CauseMap {
  /** Row key → what to mark in that row. */
  byRow: Map<string, RowCauses>;
  /** Cause key → rows it shows up in, in film order ("Show" goes through them one by one). */
  rowsOf: Map<string, string[]>;
}

/**
 * Where each cause shows up in the table: cues that are causes mark their cells,
 * jumps and drifts mark the row where they begin.
 */
export function mapCauses(run: RunOutput, rows: readonly GridRow[], t: Translate): CauseMap {
  const byRow = new Map<string, RowCauses>();
  const rowsOf = new Map<string, string[]>();
  const at = (key: string) => {
    let m = byRow.get(key);
    if (!m) { m = { cells: {}, breaks: [] }; byRow.set(key, m); }
    return m;
  };
  const nearest = (time: number) => rows.reduce<GridRow | undefined>((best, r) => (!best || Math.abs(r.start - time) < Math.abs(best.start - time) ? r : best), undefined);
  for (const tr of run.tracks) {
    tr.causes.forEach((c, index) => {
      const key = causeKey(tr.trackId, index);
      const { title } = describeCause(c, t);
      if (isRemovableCause(c)) {
        const ids = new Set(c.cueIds);
        const hits = rows.filter((row) => (row.cells[tr.trackId] ?? []).some((u) => ids.has(u.cueId)));
        for (const row of hits) at(row.key).cells[tr.trackId] = title;
        rowsOf.set(key, hits.map((r) => r.key));
      } else if (c.kind === 'jump' || c.kind === 'drift') {
        const row = nearest(c.time);
        if (!row) return;
        at(row.key).breaks.push(title);
        rowsOf.set(key, [row.key]);
      }
    });
  }
  return { byRow, rowsOf };
}

const sec = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2).replace('.', ',')} с`;

/** Title and note of a cause for the side panel. */
export function describeCause(c: Cause, t: Translate): { title: string; note: string } {
  switch (c.kind) {
    case 'credits':
      return { title: t('cause.credits', { n: c.cueIds.length }), note: `${formatShortTime(c.time)} · ${c.preview} — ${t('cause.creditsNote')}` };
    case 'extraStretch':
      return { title: t('cause.extraStretch', { n: c.cueIds.length }), note: t('cause.extraStretchNote', { from: formatShortTime(c.time), to: formatShortTime(c.until) }) };
    case 'offset':
      return { title: t('cause.offset', { value: sec(c.offset) }), note: t('cause.fixed') };
    case 'fps':
      return { title: t('cause.fps', { value: c.scale.toFixed(4) }), note: t('cause.fixed') };
    case 'jump':
      return { title: t('cause.jump', { value: sec(c.delta), time: formatShortTime(c.time) }), note: t('cause.fixed') };
    case 'drift':
      return { title: t('cause.drift', { from: sec(c.from), to: sec(c.to) }), note: `${formatShortTime(c.time)}–${formatShortTime(c.until)} · ${t('cause.fixed')}` };
  }
}
