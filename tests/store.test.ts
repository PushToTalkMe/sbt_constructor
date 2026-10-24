import { beforeEach, describe, expect, it } from 'vitest';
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
