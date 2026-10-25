import { beforeEach, describe, expect, it } from 'vitest';
import { withTiming } from '../src/core/merge/grid';
import type { Cue, Track } from '../src/core/model/types';
import { useProject } from '../src/features/project/store';

const cues = (texts: string[], shift = 0): Cue[] => texts.map((text, i) => ({ id: i + 1, start: i * 4 + shift, end: i * 4 + 2.5 + shift, text }));
const track = (id: string, lang: string, list: Cue[]): Track => ({ id, fileName: `${id}.srt`, format: 'srt', lang, dir: 'ltr', encoding: 'utf-8', encodingConfidence: 1, cues: list });

const EN = Array.from({ length: 30 }, (_, i) => `Line number ${i + 1}.`);
const RU = Array.from({ length: 30 }, (_, i) => `Строка номер ${i + 1}.`);

describe('undo and redo', () => {
  beforeEach(async () => {
    useProject.setState({
      tracks: [track('en', 'en', cues(EN)), track('ru', 'ru', cues(RU, 1.5))],
      referenceId: 'en', order: ['ru', 'en'], removed: {}, anchors: {}, resolutions: {}, edits: {}, machine: {}, timing: {},
      past: [], future: [], run: null,
    });
    await useProject.getState().alignAll();
  });

  it('undoes and redoes a text edit without aligning again', async () => {
    const st = useProject.getState();
    const run = st.run;
    st.editText('ru', 'r:3', 'Исправлено');
    expect(useProject.getState().edits).toEqual({ 'ru|r:3': 'Исправлено' });
    await useProject.getState().undo();
    expect(useProject.getState().edits).toEqual({});
    expect(useProject.getState().run).toBe(run);
    await useProject.getState().redo();
    expect(useProject.getState().edits).toEqual({ 'ru|r:3': 'Исправлено' });
    expect(useProject.getState().past.map((h) => h.label)).toEqual(['history.edit']);
  });

  it('undoes removing cues and aligns again', async () => {
    await useProject.getState().removeCues('ru', [5]);
    expect(useProject.getState().run!.tracks[0].synced.some((c) => c.id === 5)).toBe(false);
    await useProject.getState().undo();
    expect(useProject.getState().removed).toEqual({});
    expect(useProject.getState().run!.tracks[0].synced.some((c) => c.id === 5)).toBe(true);
  });

  it('a new action clears the redo stack; reviewing a machine translation removes its mark', async () => {
    const st = useProject.getState();
    st.remember('history.translate');
    st.applyTranslations([{ trackId: 'ru', rowKey: 'r:2', text: 'Перевод' }]);
    expect(useProject.getState().machine).toEqual({ 'ru|r:2': true });
    useProject.getState().editText('ru', 'r:2', 'Перевод');
    expect(useProject.getState().machine).toEqual({});
    expect(useProject.getState().edits['ru|r:2']).toBe('Перевод');
    await useProject.getState().undo();
    expect(useProject.getState().machine).toEqual({ 'ru|r:2': true });
    useProject.getState().setTiming('r:4', { start: 12, end: 15 });
    expect(useProject.getState().future).toEqual([]);
  });

  it('undoing a removed track brings it back into the merged order', async () => {
    useProject.getState().removeTrack('ru');
    expect(useProject.getState().order).toEqual(['en']);
    await useProject.getState().undo();
    expect(useProject.getState().tracks.map((x) => x.id)).toEqual(['en', 'ru']);
    expect(useProject.getState().order).toEqual(['en', 'ru']);
    expect(useProject.getState().run).not.toBeNull();
  });
});

describe('fix everything', () => {
  const AD: Cue = { id: 100, start: 0, end: 1.2, text: 'Субтитры сделал www.subs.ru' };
  const ruWithIssues = () => {
    const list = cues(RU, 1.5);
    list[6] = { ...list[6], text: 'Строка  номер 7.' };
    return [AD, ...list];
  };

  beforeEach(async () => {
    useProject.setState({
      tracks: [track('en', 'en', cues(EN)), track('ru', 'ru', ruWithIssues())],
      referenceId: 'en', order: ['ru', 'en'], removed: {}, anchors: {}, resolutions: {}, edits: {}, machine: {}, notes: {}, timing: {},
      past: [], future: [], run: null,
    });
    await useProject.getState().alignAll();
  });

  it('removes ads, applies quality fixes and is one undo step', async () => {
    const report = await useProject.getState().fixEverything({ credits: true, disputes: true, quality: true });
    const st = useProject.getState();
    expect(report.credits).toBe(1);
    expect(report.fixes).toBeGreaterThan(0);
    expect(st.removed.ru).toEqual([100]);
    expect(st.run!.tracks[0].causes.some((c) => c.kind === 'credits')).toBe(false);
    expect(Object.entries(st.edits).find(([, text]) => text === 'Строка номер 7.')).toBeTruthy();
    expect(st.past.map((h) => h.label)).toEqual(['history.fixAll']);

    await useProject.getState().undo();
    const back = useProject.getState();
    expect(back.removed).toEqual({});
    expect(back.edits).toEqual({});
    expect(back.timing).toEqual({});
    expect(back.run!.tracks[0].causes.some((c) => c.kind === 'credits')).toBe(true);
  });

  it('cuts a row too long for two lines into two subtitles; "join back" and undo restore it', async () => {
    const long = 'Я хочу писать о важном: о политике, о выборах. О международных отношениях, что мне интересно.';
    const ru = ruWithIssues().map((c) => (c.id === 5 ? { ...c, text: long } : c));
    useProject.setState({ tracks: [track('en', 'en', cues(EN)), track('ru', 'ru', ru)], past: [], future: [] });
    await useProject.getState().alignAll();
    const rowKey = useProject.getState().run!.grid.find((r) => r.cells.ru?.some((u) => u.cueId === 5))!.key;
    await useProject.getState().fixEverything({ credits: false, disputes: false, quality: true });
    const keys = () => withTiming(useProject.getState().run!.grid, useProject.getState().timing).map((r) => r.key);
    expect(keys()).toContain(`${rowKey}~1`);
    expect(keys()).toContain(`${rowKey}~2`);
    const halves = withTiming(useProject.getState().run!.grid, useProject.getState().timing).filter((r) => r.key.startsWith(`${rowKey}~`));
    expect(halves.map((r) => r.parts!.ru)).toEqual(['Я хочу писать о важном:\nо политике, о выборах.', 'О международных отношениях,\nчто мне интересно.']);

    useProject.getState().unsplit(`${rowKey}~2`);
    expect(keys()).toContain(rowKey);
    expect(keys().some((k) => k.includes('~'))).toBe(false);
    await useProject.getState().undo();
    expect(keys()).toContain(`${rowKey}~1`);
    expect(useProject.getState().past.map((h) => h.label)).toEqual(['history.fixAll']);
  });

  it('does only what is ticked', async () => {
    const report = await useProject.getState().fixEverything({ credits: false, disputes: false, quality: true });
    expect(report.credits).toBe(0);
    expect(useProject.getState().removed).toEqual({});
    expect(report.fixes).toBeGreaterThan(0);
  });
});
