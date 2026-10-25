/**
 * "Причины расхождения": things that explain why a target track disagrees with the reference.
 * Removable causes (credits, extra stretches) are offered as one-click fixes; the rest is information
 * about what synchronisation already corrected.
 */
import type { Cue } from '../model/types';
import { isNonDialogue, isRemovableCredit } from '../sync/dialogue';
import type { SyncResult } from '../sync/sync';

export type Cause =
  | { kind: 'credits'; cueIds: number[]; time: number; preview: string }
  | { kind: 'extraStretch'; cueIds: number[]; time: number; until: number }
  | { kind: 'offset'; offset: number }
  | { kind: 'fps'; scale: number }
  | { kind: 'jump'; time: number; delta: number }
  | { kind: 'drift'; from: number; to: number; time: number; until: number };

export const isRemovableCause = (c: Cause): c is Extract<Cause, { cueIds: number[] }> => 'cueIds' in c;

/**
 * @param target  target cues as loaded (not shifted)
 * @param synced  the same cues after synchronisation
 */
export function findCauses(reference: readonly Cue[], target: readonly Cue[], synced: readonly Cue[], sync: SyncResult): Cause[] {
  const causes: Cause[] = [];
  const first = target[0]?.start ?? 0;
  const span = Math.max(1, (target[target.length - 1]?.end ?? 0) - first);
  const credits = target.filter((c) => isRemovableCredit(c.text, (c.start - first) / span));
  if (credits.length) {
    causes.push({
      kind: 'credits',
      cueIds: credits.map((c) => c.id),
      // On the reference timeline, where the table shows it.
      time: synced.find((c) => c.id === credits[0].id)?.start ?? credits[0].start,
      preview: credits[0].text.replace(/<[^>]+>/g, '').split('\n')[0],
    });
  }

  // Runs of spoken lines far from any reference line: a scene that exists only in this release or text
  // added by its translator.
  const refs = [...reference].sort((a, b) => a.start - b.start);
  const covered = (c: Cue) => refs.some((r) => r.start <= c.end + 2 && r.end >= c.start - 2);
  let run: Cue[] = [];
  const flush = () => {
    if (run.length >= 4 && run[run.length - 1].end - run[0].start >= 8) {
      causes.push({ kind: 'extraStretch', cueIds: run.map((c) => c.id), time: run[0].start, until: run[run.length - 1].end });
    }
    run = [];
  };
  for (const c of [...synced].sort((a, b) => a.start - b.start)) {
    if (isNonDialogue(c.text)) continue;
    if (covered(c)) flush(); else run.push(c);
  }
  flush();

  if (sync.scale !== 1) causes.push({ kind: 'fps', scale: sync.scale });
  if (Math.abs(sync.globalOffset) >= 0.5) causes.push({ kind: 'offset', offset: sync.globalOffset });
  for (const j of sync.jumps) causes.push({ kind: 'jump', time: j.time, delta: j.delta });
  for (const s of sync.segments) {
    if (Math.abs(s.endOffset - s.startOffset) >= 0.4) {
      const first = synced.find((c) => c.id === target[s.first].id), last = synced.find((c) => c.id === target[s.last].id);
      causes.push({ kind: 'drift', from: s.startOffset, to: s.endOffset, time: first?.start ?? 0, until: last?.end ?? 0 });
    }
  }
  return causes;
}
