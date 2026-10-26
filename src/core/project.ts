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
  /**
   * Every time is multiplied by this first (the video runs at another speed: 25 fps against 23.976 and the like).
   * Time on the video = scale × time in the files + shift.
   */
  scale?: number;
  /** The video is another cut of the film: from some places on the subtitles move further, or a scene is missing. */
  cuts?: readonly TimeCut[];
}

/**
 * A place where the video's cut differs from the subtitles' (a scene added or removed). Times are those of the
 * reference track's file, so later shifts and speed changes do not move the place.
 */
export interface TimeCut {
  /** Reference file time where this piece of the film starts (the first line of it). */
  from: number;
  /** Seconds added from here on (until the next cut), on top of scale × time + shift. */
  delta: number;
  /** Lines from `from` to this reference file time are not in the video (a scene cut out of it): they go. */
  dropTo?: number;
}

/**
 * The cuts on the common timeline (after scale and shift). A cut begins a little before its first line — halfway into
 * the pause before it, at most 0.5 s — so lines of other tracks timed slightly early still fall on the right side.
 */
export function cutMap(cuts: readonly TimeCut[], reference: readonly Cue[], shift: number, scale: number) {
  const ends = reference.map((c) => c.end).sort((a, b) => a - b);
  const placed = [...cuts].sort((a, b) => a.from - b.from).map((c) => {
    const at = c.from * scale + shift;
    let prevEnd = -Infinity;
    for (const e of ends) { if (e <= at) prevEnd = e; else break; }
    return { at: at - Math.min(0.5, Math.max(0, (at - prevEnd) / 2)), delta: c.delta, dropEnd: c.dropTo === undefined ? undefined : c.dropTo * scale + shift };
  });
  const deltaAt = (t: number) => {
    let d = 0;
    for (const c of placed) { if (t >= c.at) d = c.delta; else break; }
    return d;
  };
  const dropped = (c: Cue) => placed.some((p) => p.dropEnd !== undefined && c.start >= p.at && (c.start + c.end) / 2 <= p.dropEnd + 0.25);
  return {
    deltaAt,
    /** Cues of a cut-out scene go; the others move by their piece's amount. */
    apply(cues: readonly Cue[]): Cue[] {
      if (!placed.length) return cues as Cue[];
      return cues.filter((c) => !dropped(c)).map((c) => {
        const d = deltaAt(c.start);
        if (!d) return c;
        const start = Math.max(0, Math.round((c.start + d) * 1000) / 1000);
        return { ...c, start, end: Math.max(start + 0.1, Math.round((c.end + d) * 1000) / 1000) };
      });
    },
  };
}

/** The amount added at reference file time `t` by a list of cuts (the last cut at or before it). */
const deltaAtFile = (cuts: readonly TimeCut[], t: number) => {
  let d = 0;
  for (const c of [...cuts].sort((a, b) => a.from - b.from)) { if (t >= c.from) d = c.delta; else break; }
  return d;
};

/**
 * New cuts on top of the present ones, after the whole timeline was retimed by `scale` (the amounts of the present
 * cuts are on that timeline, so they scale too). At every place either list changes, the amounts add up.
 */
export function composeCuts(present: readonly TimeCut[], scale: number, added: readonly TimeCut[]): TimeCut[] {
  const places = [...new Set([...present, ...added].map((c) => c.from))].sort((a, b) => a - b);
  return places.map((from) => {
    const drops = [...present, ...added].filter((c) => c.from === from && c.dropTo !== undefined).map((c) => c.dropTo!);
    const delta = Math.round((deltaAtFile(present, from) * scale + deltaAtFile(added, from)) * 1000) / 1000;
    return { from, delta, ...(drops.length ? { dropTo: Math.max(...drops) } : {}) };
  });
}

/**
 * Where each cut begins on the present timeline (the lines after it already moved by its amount): to move hand-made
 * times along with the cuts, and back when they are undone.
 */
export function cutsOnTimeline(cuts: readonly TimeCut[], shift: number, scale: number): Array<{ at: number; delta: number }> {
  return [...cuts].sort((a, b) => a.from - b.from).map((c) => ({ at: c.from * scale + shift + c.delta, delta: c.delta }));
}

/** Cues retimed: `scale` × time + `seconds`; nothing goes before the start of the film. */
export function shiftCues(cues: readonly Cue[], seconds: number, scale = 1): Cue[] {
  if (!seconds && scale === 1) return cues as Cue[];
  const at = (t: number) => Math.round((t * scale + seconds) * 1000) / 1000;
  return cues.map((c) => {
    const start = Math.max(0, at(c.start));
    return { ...c, start, end: Math.max(start + 0.1, at(c.end)) };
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
  const shift = input.shift ?? 0, scale = input.scale ?? 1;
  const refRemoved = new Set(input.removed[input.reference.id] ?? []);
  // Other tracks are synchronised to the reference before the cuts (both on the same, uncut timeline); then every
  // track takes the cuts on that common timeline, so a cut moves all languages at the same place.
  const uncut = shiftCues(input.reference.cues.filter((c) => !refRemoved.has(c.id)), shift, scale);
  const cuts = cutMap(input.cuts ?? [], uncut, shift, scale);
  const reference = cuts.apply(uncut);
  const targets = input.targets.slice(0, MAX_TRACKS - 1);
  const cuesOf = (track: Track) => { const removed = new Set(input.removed[track.id] ?? []); return shiftCues(track.cues.filter((c) => !removed.has(c.id)), shift, scale); };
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
    const sync = synchronize(uncut, cues, { anchors: input.anchors[track.id] ?? [] });
    const syncedUncut = applySync(cues, sync);
    const synced = cuts.apply(syncedUncut);
    const resolutions = new Map(Object.entries(input.resolutions[track.id] ?? {}).map(([id, r]) => [Number(id), r]));
    const alignment = pairTrack(reference, synced, resolutions);
    runs.set(track.id, { trackId: track.id, sync, synced, alignment, causes: findCauses(uncut, cues, syncedUncut, sync) });
  }
  for (const track of targets) {
    const source = sourceOf(track);
    if (!source) continue;
    // A translation of the reference has the reference's times: it takes the same cuts.
    const cues = source === 'reference' ? cuts.apply(cuesOf(track)) : cuesOf(track);
    runs.set(track.id, inherit(track.id, cues, reference, source === 'reference' ? source : runs.get(source.id)!));
  }
  const tracks = targets.map((t) => runs.get(t.id)!);
  const grid = buildGrid(reference, tracks.map((t) => ({ trackId: t.trackId, alignment: t.alignment })));
  return { tracks, grid };
}
