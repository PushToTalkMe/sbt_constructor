import { describe, expect, it } from 'vitest';
import { synchronize } from '../src/core/sync/sync';
import { FA_FILE, RU_FILE, hasFilm, loadTrack } from './helpers';

const fmt = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;

describe.skipIf(!hasFilm)('«Свести всё» on the real film (RU reference, FA target)', () => {
  const ru = loadTrack(RU_FILE);
  const fa = loadTrack(FA_FILE);
  const t0 = performance.now();
  const result = synchronize(ru.cues, fa.cues);
  const ms = performance.now() - t0;
  const offsetOf = (faId: number) => result.offsets[fa.cues.findIndex((c) => c.id === faId)];

  it('reports what it found', () => {
    console.log(`time ${ms.toFixed(0)} ms; scale ${result.scale}; global ${result.globalOffset.toFixed(2)} s`);
    console.log(`match ±0.3 s: before ${(result.matchBefore * 100).toFixed(1)}%, global ${(result.matchGlobal * 100).toFixed(1)}%, after ${(result.matchAfter * 100).toFixed(1)}%`);
    for (const j of result.jumps) console.log(`jump at ${fmt(j.time)} (FA #${fa.cues[j.index].id}): ${j.delta.toFixed(2)} s`);
    for (const s of result.segments) console.log(`segment FA #${fa.cues[s.first].id}–#${fa.cues[s.last].id}: ${s.startOffset.toFixed(2)} → ${s.endOffset.toFixed(2)}`);
    for (const id of [4, 23, 200, 345, 349, 640, 646, 647, 1017, 1300, 1700]) console.log(`FA #${id}: ${offsetOf(id).toFixed(2)}`);
  });

  it('runs fast enough for an interactive button', () => {
    expect(ms).toBeLessThan(5000);
  });

  it('matches far more line starts than one global shift', () => {
    expect(result.scale).toBe(1);
    expect(result.matchAfter).toBeGreaterThan(0.4);
    expect(result.matchAfter).toBeGreaterThan(result.matchGlobal + 0.1);
  });

  it('finds both jumps found by hand (19:29 and 39:26) and no spurious ones', () => {
    const near = (t: number) => result.jumps.find((j) => Math.abs(j.time - t) < 15);
    expect(near(1169)?.delta).toBeCloseTo(-2.2, 0);
    expect(near(2366)?.delta).toBeLessThan(-0.5);
    expect(result.jumps.length).toBeLessThanOrEqual(4);
  });

  it('agrees with semantically matched lines', () => {
    // "If you knew what happened" ↔ «Знали бы Вы, какой был ужас!» — almost no shift at the start.
    expect(offsetOf(4)).toBeGreaterThan(-0.4);
    expect(offsetOf(4)).toBeLessThan(0.5);
    // Before the first jump FA runs ~1.8 s early; right after it ~0.4 s late.
    expect(offsetOf(345)).toBeGreaterThan(1.4);
    expect(offsetOf(349)).toBeLessThan(0);
    // The rapid "Tony / Ronald / Joe" introductions around 1:02 are not shifted by one line.
    expect(offsetOf(1017)).toBeGreaterThan(0.6);
    expect(offsetOf(1017)).toBeLessThan(1.7);
  });
});
