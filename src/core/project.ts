/**
 * "Свести всё" for a whole project: one reference track and up to three target tracks.
 * Every run starts from the tracks as loaded (minus cues the user removed), so running it again
 * after removing a cause never accumulates earlier shifts.
 * A track translated by a model from another track is not synchronised again: it takes the placement
 * of its source cue by cue (same ids, same times), which is exact.
 */
import { findCauses, type Cause } from './align/causes';
import { pairTrack, type Resolution, type TrackAlignment, type Unit } from './align/pair';
import { buildGrid, type GridRow } from './merge/grid';
import type { Cue, Track } from './model/types';
import { applySync, synchronize, type Anchor, type SyncResult } from './sync/sync';

export const MAX_TRACKS = 4;

export interface RunInput {
  reference: Track;
  targets: readonly Track[];
  /** Track id → ids of cues removed as extra (the reference may have some too). */
  removed: Readonly<Record<string, readonly number[]>>;
  /** Track id → "this target cue is the same line as that reference cue". */
  anchors: Readonly<Record<string, readonly Anchor[]>>;
  /** Track id → cue id → how the user resolved its pairing. */
  resolutions: Readonly<Record<string, Readonly<Record<number, Resolution>>>>;
  /**
   * Seconds added to every time of the result (the subtitles are early or late on the user's video).
   * The files stay as loaded; every track is moved by the same amount, so the alignment itself does not change.
   */
  shift?: number;
}

/** Cues moved by `seconds`; nothing goes before the start of the film. */
export function shiftCues(cues: readonly Cue[], seconds: number): Cue[] {
  if (!seconds) return cues as Cue[];
  return cues.map((c) => {
    const start = Math.max(0, Math.round((c.start + seconds) * 1000) / 1000);
    return { ...c, start, end: Math.max(start + 0.1, Math.round((c.end + seconds) * 1000) / 1000) };
  });
}

export interface TrackRun {
  trackId: string;
  sync: SyncResult;
  /** Target cues on the reference timeline. */
  synced: Cue[];
  alignment: TrackAlignment;
  causes: Cause[];
  /** Placement copied from the track it was translated from. */
  inherited?: boolean;
}

export interface RunOutput {
  tracks: TrackRun[];
  grid: GridRow[];
}

const identitySync = (count: number): SyncResult => ({
  scale: 1, globalOffset: 0, offsets: new Array<number>(count).fill(0), segments: [], jumps: [], matchBefore: 1, matchGlobal: 1, matchAfter: 1,
});

/** Placement of a translation: each cue goes where its source cue went (a cue cut by lines goes whole to its first row). */
function inherit(trackId: string, cues: readonly Cue[], reference: readonly Cue[], source: TrackRun | 'reference'): TrackRun {
  const byRef = new Map<number, Unit[]>();
  const own: Cue[] = [];
  const synced: Cue[] = [];
  const put = (refId: number, c: Cue, time: number) => byRef.set(refId, [...(byRef.get(refId) ?? []), { cueId: c.id, text: c.text, time }]);
  if (source === 'reference') {
    const refIds = new Set(reference.map((r) => r.id));
    for (const c of cues) {
      synced.push(c);
      if (refIds.has(c.id)) put(c.id, c, c.start); else own.push(c);
    }
  } else {
    const timeOf = new Map(source.synced.map((c) => [c.id, c]));
    const rowOf = new Map<number, number>();
    for (const [refId, units] of source.alignment.byRef) for (const u of units) if (!rowOf.has(u.cueId)) rowOf.set(u.cueId, refId);
    for (const c of cues) {
      const at = timeOf.get(c.id);
      if (!at) continue; // its source cue was removed
      const moved = { ...c, start: at.start, end: at.end };
      synced.push(moved);
      const refId = rowOf.get(c.id);
      if (refId !== undefined) put(refId, moved, moved.start); else own.push(moved);
    }
  }
  return { trackId, sync: identitySync(synced.length), synced, alignment: { byRef, own, disputes: [], autoSplits: 0 }, causes: [], inherited: true };
}

export function runAlignment(input: RunInput): RunOutput {
  const shift = input.shift ?? 0;
  const refRemoved = new Set(input.removed[input.reference.id] ?? []);
  const reference = shiftCues(input.reference.cues.filter((c) => !refRemoved.has(c.id)), shift);
  const targets = input.targets.slice(0, MAX_TRACKS - 1);
  const cuesOf = (track: Track) => { const removed = new Set(input.removed[track.id] ?? []); return shiftCues(track.cues.filter((c) => !removed.has(c.id)), shift); };
  const sourceOf = (track: Track) => {
    const from = track.origin?.from;
    if (from === input.reference.id) return 'reference' as const;
    return targets.find((t) => t.id === from && !t.origin) ?? null;
  };

  const runs = new Map<string, TrackRun>();
  // Ordinary tracks first: translations copy their placement.
  for (const track of targets) {
    if (sourceOf(track)) continue;
    const cues = cuesOf(track);
    const sync = synchronize(reference, cues, { anchors: input.anchors[track.id] ?? [] });
    const synced = applySync(cues, sync);
    const resolutions = new Map(Object.entries(input.resolutions[track.id] ?? {}).map(([id, r]) => [Number(id), r]));
    const alignment = pairTrack(reference, synced, resolutions);
    runs.set(track.id, { trackId: track.id, sync, synced, alignment, causes: findCauses(reference, cues, synced, sync) });
  }
  for (const track of targets) {
    const source = sourceOf(track);
    if (!source) continue;
    runs.set(track.id, inherit(track.id, cuesOf(track), reference, source === 'reference' ? source : runs.get(source.id)!));
  }
  const tracks = targets.map((t) => runs.get(t.id)!);
  const grid = buildGrid(reference, tracks.map((t) => ({ trackId: t.trackId, alignment: t.alignment })));
  return { tracks, grid };
}
