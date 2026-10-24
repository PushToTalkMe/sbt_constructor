/**
 * "Свести всё", part 2 — pairing. After synchronisation every target line goes to the reference line
 * nearest in time. A target cue that covers two reference cues is cut by lines when the cut is clear;
 * otherwise it becomes a dispute for a human (the guided mode).
 */
import { splitLinesKeepingItalics, stripTags } from '../formats/tags';
import type { Cue } from '../model/types';
import { isNonDialogue } from '../sync/dialogue';

/** A piece of a target cue: the whole cue or one of its lines. */
export interface Unit {
  cueId: number;
  /** 0-based line index when the cue was cut by lines. */
  line?: number;
  text: string;
  /** Start of the unit on the reference timeline (for ordering). */
  time: number;
}

export type Resolution =
  | { kind: 'whole'; refId: number }
  | { kind: 'split'; refIds: number[] }
  | { kind: 'own' }
  | { kind: 'remove' };

export type DisputeKind = 'split' | 'between';

export interface Dispute {
  cueId: number;
  time: number;
  kind: DisputeKind;
  /** Reference cue ids the target cue touches. */
  candidates: number[];
  suggestion: Resolution;
}

export interface TrackAlignment {
  /** Reference cue id → target units shown next to it. */
  byRef: Map<number, Unit[]>;
  /** Target cues without a reference partner — they get their own rows. */
  own: Cue[];
  disputes: Dispute[];
  /** Cues cut by lines automatically. */
  autoSplits: number;
}

export interface PairOptions {
  /** A cue with no overlap still pairs with a reference cue this close (seconds). */
  maxGap?: number;
}

const overlap = (a: Cue, b: Cue) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const distance = (a: Cue, b: Cue) => Math.max(0, Math.max(a.start, b.start) - Math.min(a.end, b.end));

/** Lines of a cue with their estimated times (proportional to their length). */
function lineTimes(c: Cue): Array<{ text: string; start: number; end: number }> {
  const lines = splitLinesKeepingItalics(c.text);
  const weights = lines.map((l) => Math.max(1, stripTags(l).length));
  const total = weights.reduce((s, w) => s + w, 0);
  const d = c.end - c.start;
  let acc = 0;
  return lines.map((text, i) => {
    const start = c.start + (d * acc) / total;
    acc += weights[i];
    return { text, start, end: c.start + (d * acc) / total };
  });
}

export function pairTrack(
  reference: readonly Cue[],
  synced: readonly Cue[],
  resolutions: ReadonlyMap<number, Resolution> = new Map(),
  options: PairOptions = {},
): TrackAlignment {
  const maxGap = options.maxGap ?? 0.8;
  const refs = [...reference].sort((a, b) => a.start - b.start);
  const refById = new Map(refs.map((r) => [r.id, r]));
  const byRef = new Map<number, Unit[]>();
  const own: Cue[] = [];
  const disputes: Dispute[] = [];
  let autoSplits = 0;
  let from = 0; // sliding start index into refs (targets are sorted by time)

  const put = (refId: number, unit: Unit) => {
    const list = byRef.get(refId);
    if (list) list.push(unit); else byRef.set(refId, [unit]);
  };
  const applyResolution = (t: Cue, res: Resolution): boolean => {
    if (res.kind === 'remove') return true;
    if (res.kind === 'own') { own.push(t); return true; }
    if (res.kind === 'whole') {
      if (!refById.has(res.refId)) return false;
      put(res.refId, { cueId: t.id, text: t.text, time: t.start });
      return true;
    }
    const lines = lineTimes(t);
    if (res.refIds.length !== lines.length || res.refIds.some((id) => !refById.has(id))) return false;
    lines.forEach((l, j) => put(res.refIds[j], { cueId: t.id, line: j, text: l.text, time: l.start }));
    return true;
  };

  for (const t of [...synced].sort((a, b) => a.start - b.start)) {
    const forced = resolutions.get(t.id);
    if (forced && applyResolution(t, forced)) continue;

    while (from < refs.length && refs[from].end < t.start - 30) from++;
    const near: Cue[] = [];
    for (let j = from; j < refs.length && refs[j].start <= t.end + maxGap; j++) {
      if (refs[j].end >= t.start - maxGap) near.push(refs[j]);
    }
    const touching = near.filter((r) => overlap(r, t) > 0.05);
    if (!touching.length) {
      const nearest = near.sort((a, b) => distance(a, t) - distance(b, t))[0];
      if (nearest && distance(nearest, t) <= maxGap) put(nearest.id, { cueId: t.id, text: t.text, time: t.start });
      else own.push(t);
      continue;
    }
    const dur = Math.max(0.05, t.end - t.start);
    // Captions go with captions and speech with speech, when such a partner overlaps noticeably.
    const kind = isNonDialogue(t.text);
    const sameKind = touching.filter((r) => isNonDialogue(r.text) === kind && overlap(r, t) >= 0.3);
    const pool = sameKind.length ? sameKind : touching;
    const ranked = [...pool].sort((a, b) => overlap(b, t) - overlap(a, t));
    const main = ranked[0];
    const significant = pool.filter((r) => overlap(r, t) >= Math.max(0.3, 0.15 * dur));
    if (significant.length < 2) {
      put(main.id, { cueId: t.id, text: t.text, time: t.start });
      continue;
    }
    const lines = lineTimes(t);
    const candidates = significant.map((r) => r.id);
    if (lines.length >= 2) {
      // Each line goes to the significant reference cue nearest to the line's middle.
      const refIds = lines.map((l) => {
        const mid = (l.start + l.end) / 2;
        return significant.reduce((best, r) => {
          const d = mid < r.start ? r.start - mid : mid > r.end ? mid - r.end : 0;
          const bd = mid < best.start ? best.start - mid : mid > best.end ? mid - best.end : 0;
          return d < bd ? r : best;
        }).id;
      });
      if (new Set(refIds).size >= 2) {
        // Confident when every change of partner falls near the pause between the two reference cues.
        const confident = lines.every((l, j) => {
          if (j === 0 || refIds[j] === refIds[j - 1]) return true;
          const a = refById.get(refIds[j - 1])!, b = refById.get(refIds[j])!;
          const pause = (a.end + b.start) / 2;
          return Math.abs(l.start - pause) <= Math.max(0.45, 0.3 * dur);
        });
        const suggestion: Resolution = { kind: 'split', refIds };
        if (confident) { applyResolution(t, suggestion); autoSplits++; }
        else { disputes.push({ cueId: t.id, time: t.start, kind: 'split', candidates, suggestion }); applyResolution(t, suggestion); }
        continue;
      }
    }
    const second = ranked[1];
    const suggestion: Resolution = { kind: 'whole', refId: main.id };
    if (second && overlap(second, t) >= 0.6 * overlap(main, t)) disputes.push({ cueId: t.id, time: t.start, kind: 'between', candidates, suggestion });
    applyResolution(t, suggestion);
  }
  for (const units of byRef.values()) units.sort((a, b) => a.time - b.time || (a.line ?? 0) - (b.line ?? 0));
  return { byRef, own, disputes, autoSplits };
}
