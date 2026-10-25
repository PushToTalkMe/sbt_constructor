import { describe, expect, it } from 'vitest';
import { withTiming, type GridRow, type RowTime } from '../src/core/merge/grid';
import type { Track } from '../src/core/model/types';
import { runAlignment } from '../src/core/project';
import { checkQuality, DEFAULT_QA, fixAll, ISSUE_KINDS, type IssueKind } from '../src/core/quality/check';
import { FA_FILE, hasFilm, loadTrack, RU_FILE } from './helpers';
import { applyFixSet, makeTextOfPlain } from './qa-helpers';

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

  it('"fix all" takes the pause, then time the next row does not need — as far as allowed, even when not every language fits', () => {
    // en needs 2.5 s, ru needs 4 s; 3 s are free; the next row needs only 0.8 s and may start at most 0.5 s later.
    const p = project([row(1, 0, 2), row(2, 3.08, 5)], [
      { en: 'a'.repeat(24) + ' ' + 'b'.repeat(25), ru: 'в'.repeat(40) + ' ' + 'г'.repeat(39) },
      { en: 'Fine.', ru: 'Хорошо.' },
    ]);
    expect(checkQuality(p).find((i) => i.kind === 'cps' && i.trackId === 'en')!.fix).toEqual({ kind: 'timing', start: 0, end: 2.5 });
    expect(fixAll(p, new Set(ISSUE_KINDS)).timing).toEqual([{ rowKey: 'r:1', start: 0, end: 3.5 }, { rowKey: 'r:2', start: 3.58, end: 5 }]);
  });

  it('borrows time from the previous row that has more than it needs', () => {
    // r:2 needs 2.5 s but has 1.5 s right after r:1, which shows "Hi." for 4 s.
    const p = project([row(1, 0, 4), row(2, 4.08, 5.58), row(3, 5.66, 8)], [
      { en: 'Hi.' }, { en: 'a'.repeat(24) + ' ' + 'b'.repeat(25) }, { en: 'Fine.' },
    ]);
    const cps = checkQuality(p).find((i) => i.kind === 'cps')!;
    expect(cps.fix).toEqual({ kind: 'timing', start: 3.08, end: 5.58, also: [{ rowKey: 'r:1', start: 0, end: 3 }] });
  });

  it('cuts a line too long for two lines into two subtitles — between speakers, the same moment for every language', () => {
    const ru = '- Я хочу писать о важном: о политике, о выборах.\n- Международных отношениях, о том, что мне интересно.';
    const en = '- I want to write about things that matter: politics.\n- Foreign affairs, things I care about.';
    const p = project([row(1, 10, 16)], [{ ru, en }]);
    const issue = checkQuality(p).find((i) => i.kind === 'lineLength' && i.trackId === 'ru')!;
    expect(issue.fix?.kind).toBe('split');
    const split = issue.fix as Extract<typeof issue.fix, { kind: 'split' }>;
    expect(split.parts.ru).toEqual(['Я хочу писать о важном:\nо политике, о выборах.', 'Международных отношениях,\nо том, что мне интересно.']);
    expect(split.parts.en[0]).toContain('politics.');
    expect(split.parts.en[1]).toContain('Foreign affairs');
    expect(split.at).toBeGreaterThan(12);
    expect(split.at).toBeLessThan(14);

    // As the store shows it: two rows with their own texts; the second half of a short line is no "missing" line.
    const edits: Record<string, string> = {}, timing: Record<string, RowTime> = {};
    applyFixSet(p.rows, edits, timing, { texts: [], timing: [], splits: [{ rowKey: 'r:1', at: split.at, parts: { ...split.parts, fa: ['سلام.', ''] } }] });
    const rows = withTiming(p.rows, timing);
    expect(rows.map((r) => r.key)).toEqual(['r:1~1', 'r:1~2']);
    expect(rows[0].end).toBeLessThan(rows[1].start);
    const halves = checkQuality({ ...p, rows, textOf: makeTextOfPlain('en') });
    expect(halves.filter((i) => i.kind === 'missing' || i.kind === 'lineLength')).toEqual([]);
  });

  it('credit words mid-film are dialogue; addresses are ads anywhere', () => {
    const rows = Array.from({ length: 21 }, (_, i) => row(i + 1, i * 100, i * 100 + 3));
    const texts: Array<Record<string, string>> = rows.map(() => ({ ru: 'Да.' }));
    texts[0] = { ru: 'Да.', fa: 'زيرنويس از علی' };
    texts[1] = { ru: 'Переводчик нужен?', fa: 'این ترجمهٔ خوبی است' };
    texts[10] = { ru: 'Переведи это.', fa: 'اینو برام ترجمه کن' };
    texts[12] = { ru: 'Да.', fa: 'www.subs.ir' };
    texts[20] = { ru: 'Переводчик: Иван Петров', fa: 'ممنون' };
    const credits = checkQuality(project(rows, texts)).filter((i) => i.kind === 'credits').map((i) => `${i.rowKey} ${i.trackId}`);
    expect(credits).toEqual(['r:1 fa', 'r:13 fa', 'r:21 ru']);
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

  it.skipIf(!hasFilm)('"fix everything" cuts long rows, stretches time without overlaps and leaves nothing automatic', () => {
    const ru = loadTrack(RU_FILE, 'ru'), fa = loadTrack(FA_FILE, 'fa');
    const run = runAlignment({ reference: ru, targets: [fa], removed: {}, anchors: {}, resolutions: {} });
    const base = { rows: run.grid, tracks: [ru, fa], textOf: makeTextOfPlain('ru'), settings: DEFAULT_QA };
    const before = checkQuality(base);
    const edits: Record<string, string> = {}, timing: Record<string, RowTime> = {};
    const input = () => ({ ...base, rows: withTiming(run.grid, timing), textOf: makeTextOfPlain('ru', edits) });
    // As the store does it: again until nothing is left (halves of cut rows get a pass of their own).
    let splits = 0, passes = 0;
    for (; passes < 6; passes++) {
      const fixes = fixAll(input(), new Set(ISSUE_KINDS));
      if (!fixes.texts.length && !fixes.timing.length && !fixes.splits.length) break;
      splits += fixes.splits.length;
      applyFixSet(run.grid, edits, timing, fixes);
    }
    const after = checkQuality(input());
    const count = (list: typeof before, kind: IssueKind) => list.filter((i) => i.kind === kind).length;
    expect(passes).toBeLessThan(6);
    expect(splits).toBeGreaterThan(100);
    expect(count(after, 'overlap')).toBe(count(before, 'overlap'));
    expect(after.filter((i) => i.fix).map((i) => `${i.kind} ${i.rowKey} ${i.trackId}`)).toEqual([]);
    // What is left needs shorter text: reading speed without any time to take, or a single huge caption.
    expect(count(after, 'lineLength') + count(after, 'tooManyLines')).toBeLessThan(15);
    expect(count(after, 'cps')).toBeLessThan(count(before, 'cps') / 4);
  });
});
