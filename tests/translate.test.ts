import { describe, expect, it } from 'vitest';
import { runAlignment } from '../src/core/project';
import { speakerParts } from '../src/core/text/layout';
import { offlineRoute, pickModels, type CatalogRecord } from '../src/core/translate/offlineCatalog';
import { translateTasks, type ChatFn } from '../src/core/translate/batch';
import { glossaryPairs, hasTerm } from '../src/core/translate/glossary';
import { extractNames, matchNames } from '../src/core/translate/names';
import { buildMessages, fromModelText, parseNumbered, toModelText } from '../src/core/translate/prompt';
import { FA_FILE, hasFilm, loadTrack, RU_FILE } from './helpers';
import { makeTextOfPlain } from './qa-helpers';

describe('prompt', () => {
  it('numbers the lines, keeps line breaks as <br> and lists only the names that occur', () => {
    const glossary = [{ id: '1', terms: { ru: 'Энди', fa: 'اندی' } }, { id: '2', terms: { ru: 'Бен', fa: 'بن' } }];
    const texts = ['- Привет, Энди!\n- Привет.', 'Пока.'];
    const [system, user] = buildMessages({ from: 'ru', to: 'fa', texts, context: [{ source: 'Где она?' }], glossary: glossaryPairs(glossary, 'ru', 'fa', texts) });
    expect(system.content).toContain('from Russian into Persian');
    expect(system.content).toContain('Энди → اندی');
    expect(system.content).not.toContain('Бен');
    expect(user.content).toContain('[1] - Привет, Энди! <br> - Привет.');
    expect(user.content).toContain('[2] Пока.');
    expect(user.content).toContain('Где она?');
  });

  it('drops formatting the model does not need', () => {
    expect(toModelText('{\\an8}<font color="#fff"><i>Hi</i></font>\n‫there')).toBe('<i>Hi</i> <br> there');
  });

  it('reads numbered answers in several styles', () => {
    expect(parseNumbered('[1] один\n[2] два', 2)).toEqual(['один', 'два']);
    expect(parseNumbered('<think>hmm</think>\n1. один\n2) два\n3: три', 3)).toEqual(['один', 'два', 'три']);
    expect(parseNumbered('[1] один\n[3] три', 3)).toEqual(['один', null, 'три']);
    expect(parseNumbered('[1] первая строка\nвторая строка\n[2] два', 2)).toEqual(['первая строка <br> вторая строка', 'два']);
    expect(parseNumbered('просто перевод', 1)).toEqual(['просто перевод']);
  });

  it('turns an answer back into subtitle text', () => {
    expect(fromModelText('سلام <br> خوبی؟', 'Hi\nhow are you?')).toBe('سلام\nخوبی؟');
    expect(fromModelText('«Привет»', 'Hello')).toBe('Привет');
    expect(fromModelText('- Да. - Нет.', '- Yes.\n- No.')).toBe('- Да.\n- Нет.');
  });
});

describe('batches', () => {
  const tasks = Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, text: `line ${i}`, context: [] }));
  /** Echoes "[n] T(line n)" for every numbered input line, optionally losing some. */
  const fakeChat = (lose: (n: number, size: number) => boolean): { chat: ChatFn; calls: number[] } => {
    const calls: number[] = [];
    const chat: ChatFn = async (messages) => {
      const lines = [...messages[1].content.matchAll(/^\[(\d+)\] (.*)$/gm)];
      calls.push(lines.length);
      return lines.filter(([, n]) => !lose(Number(n), lines.length)).map(([, n, text]) => `[${n}] T(${text})`).join('\n');
    };
    return { chat, calls };
  };

  it('translates in batches', async () => {
    const { chat, calls } = fakeChat(() => false);
    const done: number[] = [];
    const result = await translateTasks(tasks, chat, { from: 'en', to: 'ru', glossary: [], batchSize: 3, onBatch: (_, d) => done.push(d) });
    expect(calls).toEqual([3, 3, 1]);
    expect(done).toEqual([3, 6, 7]);
    expect(result.lines.map((l) => l.text)).toEqual(tasks.map((t) => `T(${t.text})`));
    expect(result.failed).toEqual([]);
  });

  it('asks again for single lines the model skipped', async () => {
    const { chat, calls } = fakeChat((n, size) => size > 1 && n === 2);
    const result = await translateTasks(tasks.slice(0, 3), chat, { from: 'en', to: 'ru', glossary: [], batchSize: 3 });
    expect(calls).toEqual([3, 1]);
    expect(result.lines.find((l) => l.key === 'k1')?.text).toBe('T(line 1)');
  });

  it('halves a batch that came back mostly broken and reports lines that never came', async () => {
    const { chat, calls } = fakeChat((_, size) => size > 3);
    const result = await translateTasks(tasks.slice(0, 6), chat, { from: 'en', to: 'ru', glossary: [], batchSize: 6 });
    expect(calls).toEqual([6, 3, 3]);
    expect(result.lines).toHaveLength(6);
    const never = fakeChat(() => true);
    expect((await translateTasks(tasks.slice(0, 1), never.chat, { from: 'en', to: 'ru', glossary: [] })).failed).toEqual(['k0']);
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    const { chat } = fakeChat(() => false);
    const run = translateTasks(tasks, async (m, s) => { controller.abort(); return chat(m, s); }, { from: 'en', to: 'ru', glossary: [], batchSize: 2, signal: controller.signal });
    await expect(run).rejects.toThrow();
  });
});

describe('offline translator catalog', () => {
  const NIGHTLY = "env.channel == 'default' || env.channel == 'nightly'";
  const rec = (fromLang: string, toLang: string, fileType: string, version: string, filter = ''): CatalogRecord => ({
    fromLang, toLang, fileType, version, name: `${fileType}.${fromLang}${toLang}`, filter_expression: filter,
    attachment: { hash: `${fromLang}${toLang}-${fileType}-${version}`, size: 10, location: 'x' },
  });
  const set = (from: string, to: string, version: string, filter = '', types = ['model', 'lex', 'vocab']) => types.map((t) => rec(from, to, t, version, filter));

  it('takes the newest complete model meant for release desktops', () => {
    const catalog = pickModels([
      ...set('fa', 'en', '1.0'),
      ...set('fa', 'en', '2.0a1', NIGHTLY),
      ...set('en', 'ru', '2.0', "env.appinfo.OS != 'Android' || env.channel != 'release'"),
      ...set('en', 'ru', '2.1', "env.appinfo.OS == 'Android'"),
      ...set('ru', 'en', '2.1', '', ['model', 'lex']),
      ...set('ru', 'en', '1.0'),
      ...set('en', 'ja', '2.3', '', ['model', 'lex', 'srcvocab', 'trgvocab']),
    ], ['en', 'fa', 'ru', 'ja']);
    expect(catalog['fa>en'].version).toBe('1.0');
    expect(catalog['en>ru'].version).toBe('2.0');
    expect(catalog['ru>en'].version).toBe('1.0');
    expect(catalog['en>ja'].files.map((f) => f.type).sort()).toEqual(['lex', 'model', 'srcvocab', 'trgvocab']);
    expect(catalog['en>fa']).toBeUndefined();
  });

  it('goes through English between two other languages', () => {
    expect(offlineRoute('fa', 'ru')).toEqual([['fa', 'en'], ['en', 'ru']]);
    expect(offlineRoute('en', 'fa')).toEqual([['en', 'fa']]);
    expect(offlineRoute('zh-Hans', 'en')).toEqual([['zh-Hans', 'en']]);
    expect(offlineRoute('ru', 'ru')).toEqual([]);
    expect(offlineRoute('hy', 'ru')).toBeNull();
  });

  it('splits subtitles by speakers', () => {
    expect(speakerParts('- Are you\ncoming?\n- No.')).toEqual(['- Are you coming?', '- No.']);
    expect(speakerParts('One sentence\nover two lines')).toEqual(['One sentence over two lines']);
  });
});

describe('translated tracks', () => {
  it.skipIf(!hasFilm)('take the placement of their source cue by cue instead of being synchronised again', () => {
    const ru = loadTrack(RU_FILE, 'ru'), fa = loadTrack(FA_FILE, 'fa');
    // What a model would return: same cues, different text (captions no longer look like captions).
    const fromRu = { ...ru, id: 'en', lang: 'en', origin: { kind: 'translation' as const, from: 'ru', model: 'test' }, cues: ru.cues.filter((c) => c.id !== 5).map((c) => ({ ...c, text: `EN ${c.id}` })) };
    const fromFa = { ...fa, id: 'de', lang: 'de', origin: { kind: 'translation' as const, from: 'fa', model: 'test' }, cues: fa.cues.map((c) => ({ ...c, text: `DE ${c.id}` })) };
    const run = runAlignment({ reference: ru, targets: [fa, fromRu, fromFa], removed: { fa: [1] }, anchors: {}, resolutions: {} });
    const en = run.tracks[1], de = run.tracks[2];
    expect(en.inherited).toBe(true);
    expect(en.alignment.disputes).toEqual([]);
    expect(en.alignment.own).toEqual([]);
    // Every English cue sits in the row of the Russian cue it was translated from.
    for (const [refId, units] of en.alignment.byRef) expect(units.map((u) => u.cueId)).toEqual([refId]);
    expect(run.grid.find((r) => r.key === 'r:5')!.cells.en).toEqual([]);
    // The German one follows the Persian placement; the Persian cue removed by the user is gone from it too.
    const faRow = new Map<number, number>();
    for (const [refId, units] of run.tracks[0].alignment.byRef) for (const u of units) if (!faRow.has(u.cueId)) faRow.set(u.cueId, refId);
    for (const [refId, units] of de.alignment.byRef) for (const u of units) expect(faRow.get(u.cueId)).toBe(refId);
    expect(de.synced.some((c) => c.id === 1)).toBe(false);
    expect(de.alignment.own.map((c) => c.id)).toEqual(run.tracks[0].alignment.own.map((c) => c.id));
  });
});

describe('glossary and names', () => {
  it('matches a name with short endings but not a longer name', () => {
    expect(hasTerm('Скажи Бену правду', 'Бен')).toBe(true);
    expect(hasTerm('Это Бенжамин', 'Бен')).toBe(false);
    expect(hasTerm('سلام اندي', 'اندی')).toBe(true);
    expect(hasTerm('我叫安迪。', '安迪')).toBe(true);
  });

  it('finds names written with capitals inside sentences', () => {
    const texts = ['Where is Andie?', 'I told Andie and Ben.', 'Andie! Come here.', 'Ask Ben about it.', 'This is the Best day.', 'the best one'];
    const names = extractNames(texts).map((n) => n.name);
    expect(names).toEqual(['Andie', 'Ben']);
  });

  it.skipIf(!hasFilm)('pairs Russian names with their Persian spelling from the aligned film', () => {
    const ru = loadTrack(RU_FILE, 'ru'), fa = loadTrack(FA_FILE, 'fa');
    const run = runAlignment({ reference: ru, targets: [fa], removed: {}, anchors: {}, resolutions: {} });
    const textOf = makeTextOfPlain('ru');
    const names = extractNames(run.grid.map((r) => textOf(r, 'ru'))).map((n) => n.name);
    expect(names.slice(0, 3)).toEqual(['Энди', 'Бен', 'Делауэр']);
    expect(names).not.toContain('Bы');
    const pairs = matchNames(run.grid.map((r) => [textOf(r, 'ru'), textOf(r, 'fa')] as const), names);
    expect(pairs.get('Энди')).toBe('اندي');
    expect(pairs.get('Бен')).toBe('بن');
    expect(pairs.get('Мишель')).toBe('ميشل');
  });
});
