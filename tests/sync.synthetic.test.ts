import { describe, expect, it } from 'vitest';
import type { Cue } from '../src/core/model/types';
import { applySync, synchronize } from '../src/core/sync/sync';

/** Deterministic pseudo-random rhythm of speech: lines of 1–4 s with pauses of 0.1–3 s. */
function film(seconds = 3000, seed = 42): Cue[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const cues: Cue[] = [];
  for (let t = 5; t < seconds;) {
    const d = 1 + rnd() * 3;
    cues.push({ id: cues.length + 1, start: t, end: t + d, text: `line ${cues.length + 1}` });
    t += d + 0.1 + rnd() * 2.9;
  }
  return cues;
}

/** The same lines timed by another translator: small jitter, some lines merged away. */
function retime(ref: Cue[], map: (t: number, i: number) => number, seed = 7): Cue[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  return ref
    .filter(() => rnd() > 0.15)
    .map((c, i) => ({ ...c, id: i + 1, start: map(c.start, i) + (rnd() - 0.5) * 0.2, end: map(c.end, i) + (rnd() - 0.5) * 0.2 }));
}

const matchRate = (ref: Cue[], cues: Cue[]) =>
  cues.filter((c) => ref.some((r) => Math.abs(r.start - c.start) < 0.3)).length / cues.length;

describe('synchronisation on synthetic tracks', () => {
  const ref = film();

  it('recovers a large constant offset', () => {
    const target = retime(ref, (t) => t - 37.4);
    const r = synchronize(ref, target);
    expect(r.globalOffset).toBeCloseTo(37.4, 0);
    expect(r.jumps).toHaveLength(0);
    expect(matchRate(ref, applySync(target, r))).toBeGreaterThan(0.85);
  });

  it('recovers a frame-rate conversion (25 → 23.976 fps)', () => {
    const target = retime(ref, (t) => (t * 23.976) / 25 + 3);
    const r = synchronize(ref, target);
    expect(r.scale).toBeCloseTo(25 / 23.976, 3);
    expect(matchRate(ref, applySync(target, r))).toBeGreaterThan(0.85);
  });

  it('finds a jump at a cut and the drift around it', () => {
    // A 4.5 s scene is missing in the target release after 1500 s, plus a slow drift.
    const target = retime(ref, (t) => t + 0.0004 * t - (t > 1500 ? 4.5 : 0));
    const r = synchronize(ref, target);
    expect(r.jumps).toHaveLength(1);
    expect(r.jumps[0].time).toBeGreaterThan(1490);
    expect(r.jumps[0].time).toBeLessThan(1520);
    expect(r.jumps[0].delta).toBeCloseTo(4.5, 0);
    expect(matchRate(ref, applySync(target, r))).toBeGreaterThan(0.85);
  });

  it('obeys an anchor set by the user', () => {
    const target = retime(ref, (t) => t + 2);
    const anchored = target[100];
    const refCue = ref.find((c) => Math.abs(c.start - (anchored.start - 2)) < 0.15)!;
    const r = synchronize(ref, target, { anchors: [{ targetId: anchored.id, refId: refCue.id }] });
    expect(anchored.start + r.offsets[100]).toBeCloseTo(refCue.start, 3);
  });
});
