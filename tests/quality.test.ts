import { describe, expect, it } from 'vitest';
import { withTiming, type GridRow } from '../src/core/merge/grid';
import type { Track } from '../src/core/model/types';
import { runAlignment } from '../src/core/project';
import { checkQuality, DEFAULT_QA, fixAll, ISSUE_KINDS, type IssueKind } from '../src/core/quality/check';
import { FA_FILE, hasFilm, loadTrack, RU_FILE } from './helpers';
import { makeTextOfPlain } from './qa-helpers';

const track = (id: string, lang: string, dir: 'ltr' | 'rtl' = 'ltr'): Track => ({ id, fileName: `${id}.srt`, format: 'srt', lang, dir, encoding: 'utf-8', encodingConfidence: 1, cues: [] });
const row = (n: number, start: number, end: number): GridRow => ({ key: `r:${n}`, start, end, cells: {}, status: 'ok' });

/** A small project: texts[rowIndex][trackId]. */
function project(rows: GridRow[], texts: Array<Record<string, string>>) {
  const tracks = [track('en', 'en'), track('fa', 'fa', 'rtl'), track('ru', 'ru')];
  const textOf = (r: GridRow, id: string) => texts[rows.indexOf(r)]?.[id] ?? '';
  return { rows, tracks, textOf, settings: DEFAULT_QA };
}

const kinds = (issues: Array<{ kind: IssueKind }>) => [...new Set(issues.map((i) => i.kind))].sort();

describe('quality checks', () => {
  it('finds text problems and offers fixes', () => {
    const p = project([row(1, 0, 4), row(2, 10, 14)], [
      { en: 'This line is definitely much too long to be read comfortably', fa: 'فردا شب ميام -', ru: 'Знали бы Bы  правду' },
      { en: '<i>Unclosed italics', fa: 'سلام', ru: 'www.subs.ru' },
    ]);
    const issues = checkQuality(p);
    expect(kinds(issues)).toEqual(['arabicLetters', 'credits', 'lineLength', 'mixedAlphabets', 'rtlOrder', 'spaces', 'tags']);
    const fixOf = (kind: IssueKind) => { const f = issues.find((i) => i.kind === kind)!.fix; return f?.kind === 'text' ? f.text : null; };
    expect(fixOf('lineLength')!.split('\n')).toHaveLength(2);
    expect(fixOf('arabicLetters')).toBe('فردا شب میام -');
    expect(fixOf('rtlOrder')).toBe('‫- فردا شب ميام‬');
    expect(fixOf('mixedAlphabets')).toBe('Знали бы Вы  правду');
    expect(fixOf('tags')).toBe('<i>Unclosed italics</i>');
    expect(fixOf('credits')).toBe('');
  });

  it('applies several fixes of one cell one after another', () => {
    const p = project([row(1, 0, 4)], [{ fa: 'فردا شب ميام -', ru: 'Знали бы Bы  правду' }]);
    const { texts } = fixAll(p, new Set(ISSUE_KINDS));
    expect(texts).toEqual([
      { trackId: 'fa', rowKey: 'r:1', text: '‫- فردا شب میام‬' },
      { trackId: 'ru', rowKey: 'r:1', text: 'Знали бы Вы правду' },
    ]);
  });

  it('stretches rows that are read too fast into the free time around them', () => {
    // 50 characters in 2 s = 25 cps; at 20 cps it needs 2.5 s — there is room before the next row.
    const p = project([row(1, 0, 2), row(2, 5, 7), row(3, 7.05, 7.5)], [
      { en: 'a'.repeat(24) + ' ' + 'b'.repeat(25) },
      { en: 'Fine.' },
      { en: 'Hi.' },
    ]);
    const issues = checkQuality(p);
    const cps = issues.find((i) => i.kind === 'cps')!;
    expect(cps.info).toEqual({ n: 25, max: 20 });
    expect(cps.fix).toEqual({ kind: 'timing', start: 0, end: 2.5 });
    const short = issues.find((i) => i.kind === 'tooShort')!;
    expect(short.rowKey).toBe('r:3');
    expect(short.fix).toEqual({ kind: 'timing', start: 7.05, end: 7.85 });
  });

  it('finds overlapping rows and missing translations', () => {
    const p = project([row(1, 0, 3), row(2, 2.5, 4)], [{ en: 'One.', fa: 'یک.', ru: 'Раз.' }, { en: 'Two.', fa: 'دو.' }]);
    const issues = checkQuality(p);
    expect(issues.find((i) => i.kind === 'overlap')!.fix).toEqual({ kind: 'timing', start: 0, end: 2.42 });
    expect(issues.filter((i) => i.kind === 'missing').map((i) => `${i.rowKey}/${i.trackId}`)).toEqual(['r:2/ru']);
  });

  it('checks names from the glossary', () => {
    const p = { ...project([row(1, 0, 3)], [{ en: 'Hi, Andie!', ru: 'Привет, Энди!', fa: 'سلام!' }]), glossary: [{ id: 'g', terms: { en: 'Andie', ru: 'Энди', fa: 'اندی' } }] };
    const g = checkQuality(p).filter((i) => i.kind === 'glossary');
    expect(g).toEqual([{ kind: 'glossary', rowKey: 'r:1', trackId: 'fa', info: { term: 'اندی', source: 'Andie' } }]);
  });

  it.skipIf(!hasFilm)('cleans the real Persian file: after "fix all" those issues are gone', () => {
    const ru = loadTrack(RU_FILE, 'ru'), fa = loadTrack(FA_FILE, 'fa');
    const run = runAlignment({ reference: ru, targets: [fa], removed: {}, anchors: {}, resolutions: {} });
    const input = { rows: run.grid, tracks: [ru, fa], textOf: makeTextOfPlain('ru'), settings: DEFAULT_QA };
    const before = checkQuality(input);
    const count = (list: typeof before, kind: IssueKind) => list.filter((i) => i.kind === kind).length;
    expect(count(before, 'arabicLetters')).toBeGreaterThan(1000);
    expect(count(before, 'rtlOrder')).toBeGreaterThan(400);
    expect(count(before, 'mixedAlphabets')).toBeGreaterThan(100);
    // A credit glued to a real line: only the credit goes.
    const glued = before.find((i) => i.kind === 'credits' && i.rowKey === 'r:1332')!;
    expect(glued.fix).toEqual({ kind: 'text', text: 'سرخس عشقمونه -\nاوه ، بني بو بو بو' });

    const fixes = fixAll(input, new Set<IssueKind>(['arabicLetters', 'rtlOrder', 'mixedAlphabets', 'credits']));
    const edits = Object.fromEntries(fixes.texts.map((f) => [`${f.trackId}|${f.rowKey}`, f.text]));
    const after = checkQuality({ ...input, textOf: makeTextOfPlain('ru', edits) });
    const left = after.filter((i) => ['arabicLetters', 'rtlOrder', 'mixedAlphabets', 'credits'].includes(i.kind));
    expect(left.map((i) => `${i.kind} ${i.rowKey} ${JSON.stringify(makeTextOfPlain('ru', edits)(run.grid.find((r) => r.key === i.rowKey)!, i.trackId!))}`)).toEqual([]);
  });

  it.skipIf(!hasFilm)('"fix everything" stretches rows into pauses without making them overlap', () => {
    const ru = loadTrack(RU_FILE, 'ru'), fa = loadTrack(FA_FILE, 'fa');
    const run = runAlignment({ reference: ru, targets: [fa], removed: {}, anchors: {}, resolutions: {} });
    const input = { rows: run.grid, tracks: [ru, fa], textOf: makeTextOfPlain('ru'), settings: DEFAULT_QA };
    const before = checkQuality(input);
    const fixes = fixAll(input, new Set(ISSUE_KINDS));
    expect(fixes.timing.length).toBeGreaterThan(200);
    const edits = Object.fromEntries(fixes.texts.map((f) => [`${f.trackId}|${f.rowKey}`, f.text]));
    const timing = Object.fromEntries(fixes.timing.map((f) => [f.rowKey, { start: f.start, end: f.end }]));
    const after = checkQuality({ ...input, rows: withTiming(run.grid, timing), textOf: makeTextOfPlain('ru', edits) });
    const count = (list: typeof before, kind: IssueKind) => list.filter((i) => i.kind === kind).length;
    expect(count(after, 'overlap')).toBe(count(before, 'overlap'));
    // Every automatic fix was applied: what is left needs a person (shorter text).
    expect(after.filter((i) => i.fix && i.kind !== 'cps' && i.kind !== 'tooShort')).toEqual([]);
    expect(count(after, 'cps')).toBeLessThan(count(before, 'cps') / 3);
  });
});
