import { describe, expect, it } from 'vitest';
import { decodeBytes } from '../src/core/encoding';
import { parseSrt } from '../src/core/formats';
import { mergedCues, toAss, unitsText, type TextOf } from '../src/core/merge/export';
import type { GridRow } from '../src/core/merge/grid';
import type { Track } from '../src/core/model/types';
import { buildFiles } from '../src/features/export/buildFiles';

const ru: Track = { id: 'ru', fileName: 'Movie.RUS.srt', format: 'srt', lang: 'ru', dir: 'ltr', encoding: 'windows-1251', encodingConfidence: 1, cues: [] };
const fa: Track = { id: 'fa', fileName: 'Movie.FA.srt', format: 'srt', lang: 'fa', dir: 'rtl', encoding: 'windows-1256', encodingConfidence: 1, cues: [] };

const rows: GridRow[] = [
  { key: 'r:1', start: 1, end: 2, ref: { id: 1, start: 1, end: 2, text: '- Привет.' }, cells: { fa: [{ cueId: 1, text: 'سلام', time: 1 }] }, status: 'ok' },
  { key: 'r:2', start: 3, end: 4, ref: { id: 2, start: 3, end: 4, text: 'Только русский' }, cells: { fa: [] }, status: 'refOnly' },
  { key: 'o:fa:2', start: 5, end: 6, cells: { fa: [{ cueId: 2, text: 'فقط فارسی', time: 5 }] }, status: 'own' },
];
const textOf: TextOf = (row, id) => (id === 'ru' ? row.ref?.text ?? '' : unitsText(row.cells[id] ?? []));

describe('export', () => {
  it('merged SRT stacks languages in the chosen order and skips empty parts', () => {
    const cues = mergedCues(rows, ['fa', 'ru'], 'stack', textOf);
    expect(cues.map((c) => c.text)).toEqual(['سلام\n- Привет.', 'Только русский', 'فقط فارسی']);
  });

  it('"split" puts the first language at the top of the frame', () => {
    const cues = mergedCues(rows, ['fa', 'ru'], 'split', textOf);
    expect(cues[0].text).toBe('{\\an8}سلام');
    expect(cues[1]).toMatchObject({ start: 1, end: 2, text: '- Привет.' });
  });

  it('ASS has a style per language and one dialogue line per row', () => {
    const ass = toAss(rows, ['fa', 'ru'], 'split', textOf);
    expect(ass).toContain('Style: T1,');
    expect(ass).toContain('Style: T2,');
    expect(ass.match(/^Dialogue:/gm)).toHaveLength(4);
  });

  it('builds files: merged in UTF-8, separate tracks in their original code pages on identical timings', () => {
    const files = buildFiles({ rows, tracks: [ru, fa], order: ['fa', 'ru'], look: 'stack', files: { merged: true, ass: false, separate: true, vtt: false }, encoding: 'original', baseName: 'Movie', textOf });
    expect(files.map((f) => [f.name, f.encoding])).toEqual([['Movie.FA-RU.srt', 'utf-8'], ['Movie.FA.srt', 'windows-1256'], ['Movie.RU.srt', 'windows-1251']]);
    const faCues = parseSrt(decodeBytes(files[1].bytes, 'windows-1256').text);
    const ruCues = parseSrt(decodeBytes(files[2].bytes, 'windows-1251').text);
    expect(faCues[0]).toMatchObject({ start: 1, end: 2, text: 'سلام' });
    expect(ruCues[0]).toMatchObject({ start: 1, end: 2, text: '- Привет.' });
    expect(files.every((f) => f.unmappable === 0)).toBe(true);
  });

  it('adds direction marks to Persian lines: an embedding in UTF-8, RLM in Windows-1256, nothing lost', () => {
    const marked: TextOf = (row, id) => (id === 'fa' && row.key === 'r:1' ? 'سلام.\nخوبی؟ -' : textOf(row, id));
    const options = { rows, tracks: [ru, fa], order: ['fa', 'ru'], look: 'stack' as const, files: { merged: true, ass: false, separate: true, vtt: false }, baseName: 'Movie', textOf: marked, rtlMarks: true };
    const utf = buildFiles({ ...options, encoding: 'utf-8' });
    const merged = new TextDecoder().decode(utf[0].bytes);
    expect(merged).toContain('‫سلام.‬');
    // A line still typed in visual order is left as it is: marks would turn it the wrong way.
    expect(merged).toContain('\nخوبی؟ -');
    const legacy = buildFiles({ ...options, encoding: 'original' });
    const faFile = legacy.find((f) => f.name === 'Movie.FA.srt')!;
    expect(faFile.unmappable).toBe(0);
    expect(decodeBytes(faFile.bytes, 'windows-1256').text).toContain('‏سلام.‏');
  });

  it('numbers files of two tracks in the same language instead of overwriting one', () => {
    const ru2: Track = { ...ru, id: 'ru2', fileName: 'Other.RUS.srt' };
    const files = buildFiles({ rows, tracks: [ru, ru2], order: ['ru', 'ru2'], look: 'stack', files: { merged: false, ass: false, separate: true, vtt: false }, encoding: 'utf-8', baseName: 'Movie', textOf: (r) => r.ref?.text ?? '' });
    expect(files.map((f) => f.name)).toEqual(['Movie.RU.srt', 'Movie.RU.2.srt']);
  });
});
