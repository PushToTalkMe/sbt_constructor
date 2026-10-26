import { beforeEach, describe, expect, it } from 'vitest';
import type { Cue, Track } from '../src/core/model/types';
import { openProject, projectFromText, projectToText, ProjectFileError, useProjectFile } from '../src/features/project/projectFile';
import { EMPTY_PROJECT, projectDataOf, useProject } from '../src/features/project/store';

const cues = (texts: string[], shift = 0): Cue[] => texts.map((text, i) => ({ id: i + 1, start: i * 4 + shift, end: i * 4 + 2.5 + shift, text }));
const track = (id: string, lang: string, list: Cue[]): Track => ({ id, fileName: `${id}.srt`, format: 'srt', lang, dir: lang === 'fa' ? 'rtl' : 'ltr', encoding: 'windows-1251', encodingConfidence: 0.9, cues: list });
const EN = Array.from({ length: 12 }, (_, i) => `Line number ${i + 1}.`);
const RU = Array.from({ length: 12 }, (_, i) => `Строка номер ${i + 1}.`);

describe('project file', () => {
  beforeEach(() => {
    useProject.setState({
      ...EMPTY_PROJECT,
      tracks: [track('en', 'en', cues(EN)), track('ru', 'ru', cues(RU, 1.5))],
      referenceId: 'en', order: ['ru', 'en'],
      edits: { 'ru|r:3': 'Исправлено' }, machine: { 'ru|r:3': true }, notes: { 'ru|r:3': 'смысл' },
      timing: { 'r:4': { start: 12, end: 15 } }, timeShift: 0.4,
      glossary: [{ terms: { en: 'Andie', ru: 'Энди' } } as never], filmNotes: '- Энди — женщина.',
      raw: { en: new Uint8Array([1, 2, 3, 250]), ru: new Uint8Array([0xc0, 0xc1]) },
      past: [], future: [], run: null,
    });
  });

  it('keeps everything: tracks, decisions, edits, notes and the original bytes', () => {
    const st = useProject.getState();
    const text = projectToText(projectDataOf(st), st.raw);
    const back = projectFromText(text);
    expect(back.data).toEqual(projectDataOf(st));
    expect(back.raw).toEqual(st.raw);
    expect(JSON.parse(text)).toMatchObject({ format: 'subconstructor-project', version: 1 });
  });

  it('says what is wrong with a file that is not a project', () => {
    const problem = (text: string) => { try { projectFromText(text); return null; } catch (e) { return (e as ProjectFileError).problem; } };
    expect(problem('1\n00:00:01,000 --> 00:00:02,000\nHi')).toBe('notProject');
    expect(problem('{"tracks": []}')).toBe('notProject');
    expect(problem('{"format":"subconstructor-project","version":7,"project":{"tracks":[]}}')).toBe('newer');
    expect(problem('{"format":"subconstructor-project","version":1,"project":{"tracks":[{"id":"x","lang":"en","cues":[{"id":1}]}]}}')).toBe('damaged');
  });

  it('fills settings a file from an older version does not have', () => {
    const old = { format: 'subconstructor-project', version: 1, project: { tracks: [track('en', 'en', cues(EN))], referenceId: 'gone', qa: { maxCps: 17 } } };
    const { data } = projectFromText(JSON.stringify(old));
    expect(data.qa).toEqual({ ...EMPTY_PROJECT.qa, maxCps: 17 });
    expect(data.timeShift).toBe(0);
    expect(data.referenceId).toBe('en');
  });

  it('opening a project replaces the current one, aligns it and starts the history anew', async () => {
    const st = useProject.getState();
    const text = projectToText(projectDataOf(st), st.raw);
    // Something else is open now, with history.
    useProject.setState({ ...EMPTY_PROJECT, tracks: [track('fa', 'fa', cues(RU))], referenceId: 'fa', raw: {} });
    useProject.getState().remember('history.edit');
    useProjectFile.setState({ dirty: false, place: null });

    await openProject(new File([text], 'film.subproj'));
    const now = useProject.getState();
    expect(now.tracks.map((x) => x.id)).toEqual(['en', 'ru']);
    expect(now.edits).toEqual({ 'ru|r:3': 'Исправлено' });
    expect(now.raw.ru).toEqual(new Uint8Array([0xc0, 0xc1]));
    expect(now.past).toEqual([]);
    expect(now.run).not.toBeNull();
    expect(now.tab).toBe('align');
    expect(useProjectFile.getState()).toMatchObject({ place: { name: 'film.subproj' }, dirty: false });

    // Any change makes it unsaved again.
    now.editText('ru', 'r:5', 'Новое');
    expect(useProjectFile.getState().dirty).toBe(true);
  });
});

describe('adding files', () => {
  beforeEach(async () => {
    useProject.setState({
      ...EMPTY_PROJECT,
      tracks: [track('en', 'en', cues(EN)), track('ru', 'ru', cues(RU, 1.5))],
      referenceId: 'en', order: ['ru', 'en'], anchors: { ru: [{ targetId: 2, refId: 2 }] }, raw: {}, past: [], future: [], run: null,
    });
  });

  it('an added file can become the reference at once (taken out of a video as the original)', async () => {
    const srt = '1\n00:00:01,000 --> 00:00:03,000\nسلام\n\n2\n00:00:05,000 --> 00:00:07,000\nخداحافظ\n';
    await useProject.getState().addFiles([new File([srt], 'Film.fa.srt')], { reference: 'Film.fa.srt' });
    const st = useProject.getState();
    const added = st.tracks.find((x) => x.fileName === 'Film.fa.srt')!;
    expect(st.referenceId).toBe(added.id);
    expect(st.anchors).toEqual({});
    expect(st.order.at(-1)).toBe(added.id);
    expect(st.past.map((h) => h.label)).toEqual(['history.addFiles']);
  });

  it('without a choice the reference stays', async () => {
    await useProject.getState().addFiles([new File(['1\n00:00:01,000 --> 00:00:03,000\nHallo\n'], 'Film.de.srt')]);
    expect(useProject.getState().referenceId).toBe('en');
    expect(useProject.getState().anchors).toEqual({ ru: [{ targetId: 2, refId: 2 }] });
  });

  it('reads ASS files', async () => {
    const ass = '[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\i1}Hallo{\\i0}\\Nwelt\n';
    await useProject.getState().addFiles([new File([ass], 'Film.de.ass')]);
    const added = useProject.getState().tracks.find((x) => x.fileName === 'Film.de.ass')!;
    expect(added.format).toBe('ass');
    expect(added.cues).toEqual([{ id: 1, start: 1, end: 2.5, text: '<i>Hallo</i>\nwelt' }]);
  });
});
