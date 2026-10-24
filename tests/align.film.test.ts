import { describe, expect, it } from 'vitest';
import { isRemovableCause } from '../src/core/align/causes';
import { mergedCues, trackCues, unitsText } from '../src/core/merge/export';
import type { GridRow } from '../src/core/merge/grid';
import { runAlignment, type RunInput } from '../src/core/project';
import { FA_FILE, RU_FILE, hasFilm, loadTrack } from './helpers';

describe.skipIf(!hasFilm)('pairing and export on the real film', () => {
  const ru = loadTrack(RU_FILE, 'ru');
  const fa = loadTrack(FA_FILE, 'fa');
  const input: RunInput = { reference: ru, targets: [fa], removed: {}, anchors: {}, resolutions: {} };
  const t0 = performance.now();
  const out = runAlignment(input);
  const ms = performance.now() - t0;
  const run = out.tracks[0];
  const row = (refId: number) => out.grid.find((r) => r.key === `r:${refId}`)!;
  const textOf = (r: GridRow, id: string) => (id === 'ru' ? r.ref?.text ?? '' : unitsText(r.cells[id] ?? []));

  it('detects languages and encodings', () => {
    expect(ru).toMatchObject({ lang: 'ru', dir: 'ltr', encoding: 'windows-1251' });
    expect(fa).toMatchObject({ lang: 'fa', dir: 'rtl', encoding: 'windows-1256' });
  });

  it('summary', () => {
    const rows = out.grid;
    console.log(`run ${ms.toFixed(0)} ms; rows ${rows.length}; ok ${rows.filter((r) => r.status === 'ok').length}; split ${rows.filter((r) => r.status === 'split').length}; ` +
      `dispute ${rows.filter((r) => r.status === 'dispute').length}; refOnly ${rows.filter((r) => r.status === 'refOnly').length}; own ${rows.filter((r) => r.status === 'own').length}`);
    console.log(`auto splits ${run.alignment.autoSplits}; disputes ${run.alignment.disputes.length} (` +
      `${run.alignment.disputes.filter((d) => d.kind === 'split').length} split, ${run.alignment.disputes.filter((d) => d.kind === 'between').length} between)`);
    for (const c of run.causes) console.log('cause', JSON.stringify(c).slice(0, 160));
    expect(ms).toBeLessThan(8000);
  });

  it('pairs known lines the way we did by hand', () => {
    // FA #348 "سلام / سلام" covers «Привет» and «Здрасьте»: cut by lines.
    expect(row(270).cells.fa.map((u) => [u.cueId, u.line])).toEqual([[347, undefined], [348, 0]]);
    expect(row(271).cells.fa.map((u) => [u.cueId, u.line])).toEqual([[348, 1]]);
    expect(row(272).cells.fa.map((u) => u.cueId)).toEqual([349]);
    // FA #356 covers «Ты - псих? / Иногда…» and «Возможно».
    expect(row(279).cells.fa.map((u) => [u.cueId, u.line])).toEqual([[356, 1]]);
    // The 19:33 jump: «Привет» (RU #270) gets the Persian greeting, not a line from before the cut.
    expect(row(269).cells.fa.map((u) => u.cueId)).toEqual([345, 346]);
  });

  it('finds the translators’ credits as a removable cause', () => {
    const credits = run.causes.find((c) => c.kind === 'credits');
    expect(credits && isRemovableCause(credits) && credits.cueIds).toEqual(expect.arrayContaining([1, 1722, 1723, 1724]));
    expect(run.causes.filter((c) => c.kind === 'jump')).toHaveLength(2);
  });

  it('keeps disputes to a small share of the film', () => {
    expect(run.alignment.disputes.length).toBeLessThan(out.grid.length * 0.05);
    expect(out.grid.filter((r) => r.ref && r.cells.fa.length).length).toBeGreaterThan(1200);
  });

  it('after removing the credits and running again, they are gone and nothing else changes much', () => {
    const credits = run.causes.find(isRemovableCause)!;
    const again = runAlignment({ ...input, removed: { fa: credits.cueIds } });
    expect(again.tracks[0].causes.some((c) => c.kind === 'credits')).toBe(false);
    expect(again.tracks[0].sync.matchAfter).toBeGreaterThan(0.4);
  });

  it('exports separate tracks on identical timings and a merged file', () => {
    const ruCues = trackCues(out.grid, 'ru', textOf);
    const faCues = trackCues(out.grid, 'fa', textOf);
    const ruTimes = new Set(ruCues.map((c) => `${c.start}|${c.end}`));
    const shared = faCues.filter((c) => ruTimes.has(`${c.start}|${c.end}`));
    // Every Persian cue either shares its timing with a Russian cue or is a Persian-only row.
    expect(shared.length + out.grid.filter((r) => r.status === 'own').length).toBe(faCues.length);
    const merged = mergedCues(out.grid, ['fa', 'ru'], 'stack', textOf);
    expect(merged.length).toBe(out.grid.filter((r) => textOf(r, 'ru') || textOf(r, 'fa')).length);
    for (let i = 1; i < merged.length; i++) expect(merged[i].start).toBeGreaterThanOrEqual(merged[i - 1].start);
  });
});
