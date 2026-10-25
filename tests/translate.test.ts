import { describe, expect, it } from 'vitest';
import { runAlignment } from '../src/core/project';
import { speakerParts } from '../src/core/text/layout';
import { offlineRoute, pickModels, type CatalogRecord } from '../src/core/translate/offlineCatalog';
import { buildReviewMessages, CONTINUES, parseReview } from '../src/core/translate/review';
import { translateTasks, type ChatFn } from '../src/core/translate/batch';
import { glossaryPairs, hasTerm } from '../src/core/translate/glossary';
import { extractNames, matchNames } from '../src/core/translate/names';
import { buildMessages, buildNotesMessages, estimateTokens, filmText, fromModelText, notesFromAnswer, parseNumbered, toModelText } from '../src/core/translate/prompt';
import { filmContextSize } from '../src/features/translate/providers';
import { FA_FILE, hasFilm, loadTrack, RU_FILE } from './helpers';
import { makeTextOfPlain } from './qa-helpers';

describe('prompt', () => {
  it('numbers the lines, keeps line breaks as <br> and lists only the names that occur', () => {
    const glossary = [{ id: '1', terms: { ru: 'Энди', fa: 'اندی' } }, { id: '2', terms: { ru: 'Бен', fa: 'بن' } }];
    const texts = ['- Привет, Энди!\n- Привет.', 'Пока.'];
    const [system, user] = buildMessages({ from: 'ru', to: 'fa', texts, context: [{ source: 'Где она?' }], glossary: glossaryPairs(glossary, 'ru', 'fa', texts) });
    expect(system.content).toContain('from Russian into Persian');
    expect(user.content).toContain('Энди → اندی');
    expect(user.content).not.toContain('Бен');
    expect(user.content).toContain('[1] - Привет, Энди! <br> - Привет.');
    expect(user.content).toContain('[2] Пока.');
    expect(user.content).toContain('Где она?');
  });

  it('shows the lines around, the notes and the whole film — the unchanging part first', () => {
    const film = filmText(['Привет, Энди!', '<i>Пошли.</i>\nДа.', 'Пока.']);
    expect(film).toBe('Привет, Энди!\n<i>Пошли.</i> <br> Да.\nПока.');
    const notes = 'Энди — женщина. Бен — мужчина; с Энди на «ты».';
    const a = buildMessages({ from: 'ru', to: 'en', texts: ['Пошли.'], context: [{ source: 'Привет, Энди!', target: 'Hi, Andie!' }], after: ['Пока.'], glossary: [['Энди', 'Andie']], notes, film });
    const b = buildMessages({ from: 'ru', to: 'en', texts: ['Пока.'], context: [], glossary: [], notes, film });
    // The system part does not depend on the batch: the server can keep it processed between requests.
    expect(a[0].content).toBe(b[0].content);
    expect(a[0].content.indexOf(film)).toBeLessThan(a[0].content.indexOf('You translate film subtitles'));
    expect(a[0].content).toContain(notes);
    expect(a[1].content).toContain('Привет, Энди!  =>  Hi, Andie!');
    expect(a[1].content).toContain('Subtitles right after, for context only (do not translate them):\nПока.');
    // The lines to translate come last, so nothing after them looks like one more line to translate.
    expect(a[1].content.trim().endsWith('[1] Пошли.')).toBe(true);
  });

  it('writes the film notes part by part, keeping what it has', () => {
    const [system, user] = buildNotesMessages({ lang: 'ru', notes: 'Энди — женщина.', lines: ['Бен, ты где?', 'Я пошёл.'], from: 220, total: 2207, inLang: 'ru' });
    expect(system.content).toContain('in Russian');
    expect(system.content).toContain('male or female');
    expect(user.content).toContain('Notes so far:\nЭнди — женщина.');
    expect(user.content).toContain('Subtitles 221–222 of 2207:\nБен, ты где?\nЯ пошёл.');
    expect(notesFromAnswer('<think>hmm</think>\n```\n- Бен — мужчина\n```')).toBe('- Бен — мужчина');
  });

  it('estimates tokens on the high side for every script', () => {
    expect(estimateTokens('Hello there, how are you?')).toBeGreaterThanOrEqual(6);
    expect(estimateTokens('Привет, как дела?')).toBeGreaterThanOrEqual(6);
    expect(estimateTokens('你好，你怎么样？')).toBeGreaterThanOrEqual(8);
    expect(filmContextSize(18_000)).toBe(32_768);
    expect(filmContextSize(0)).toBe(8192);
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

  it('shows the lines before the first and after the last line of a batch', async () => {
    const seen: string[] = [];
    const chat: ChatFn = async (messages) => {
      seen.push(messages[1].content);
      return [...messages[1].content.matchAll(/^\[(\d+)\] (.*)$/gm)].map(([, n, text]) => `[${n}] T(${text})`).join('\n');
    };
    const around = tasks.slice(0, 4).map((task, i) => ({ ...task, context: [{ source: `before ${i}` }], after: [`after ${i}`] }));
    await translateTasks(around, chat, { from: 'en', to: 'ru', glossary: [], batchSize: 2, notes: 'N', film: 'F' });
    expect(seen[0]).toContain('before 0');
    expect(seen[0]).toContain('after 1');
    expect(seen[0]).not.toContain('after 0');
    expect(seen[1]).toContain('before 2');
    expect(seen[1]).toContain('after 3');
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    const { chat } = fakeChat(() => false);
    const run = translateTasks(tasks, async (m, s) => { controller.abort(); return chat(m, s); }, { from: 'en', to: 'ru', glossary: [], batchSize: 2, signal: controller.signal });
    await expect(run).rejects.toThrow();
  });
});

describe('meaning review', () => {
  const rows = [
    { key: 'r:1', texts: { ru: 'Привет, Энди!', fa: 'خداحافظ', en: 'Hi, Andie!' } },
    { key: 'r:2', texts: { ru: 'Пока.', fa: '', en: 'Bye.' } },
  ];
  it('shows every language of a row together and asks for JSON', () => {
    const [system, user] = buildReviewMessages({ reference: 'ru', langs: ['fa', 'en'], rows, context: [], glossary: [['Энди', 'اندی']], explainIn: 'ru', limits: { line: { fa: 42, en: 40 }, lines: 2 } });
    expect(system.content).toContain('The reference is Russian (ru)');
    expect(system.content).toContain('at most 2 lines of at most this many characters (fa: 42, en: 40)');
    expect(user.content).toContain('Энди → اندی');
    expect(system.content).toContain('in Russian saying what was wrong');
    expect(user.content).toContain('[1] ru: Привет, Энди! | fa: خداحافظ | en: Hi, Andie!');
    expect(user.content).toContain('[2] ru: Пока. | fa: — | en: Bye.');
  });

  it('checks with the rows around, the notes and the film, the unchanging part first', () => {
    const base = { reference: 'ru', langs: ['fa'], context: [rows[0]], glossary: [], explainIn: 'ru', notes: 'Энди — женщина.', film: 'Привет, Энди!\nПока.' };
    const [a, userA] = buildReviewMessages({ ...base, rows: [rows[1]], after: [rows[0]] });
    const [b] = buildReviewMessages({ ...base, rows: [{ ...rows[1], shorten: { fa: 10 } }], glossary: [['Энди', 'اندی']] });
    expect(a.content).toBe(b.content);
    expect(a.content.startsWith('The whole film')).toBe(true);
    expect(a.content).toContain('Энди — женщина.');
    expect(userA.content).toContain('Rows right after, for context only:\nru: Привет, Энди! | fa: خداحافظ');
  });

  it('reads corrections from a wrapped answer and ignores lines that are fine', () => {
    const answer = 'Here you go:\n```json\n{"rows":[{"n":1,"fa":{"fix":"سلام، اندی!","why":"противоположный смысл"},"en":"ok"},{"n":2,"fa":{"fix":"خداحافظ.","why":"нет строки"},"en":{"fix":"Bye.","why":"same"}}]}\n```';
    expect(parseReview(answer, { rows, langs: ['fa', 'en'] })).toEqual([
      { key: 'r:1', lang: 'fa', fix: 'سلام، اندی!', why: 'противоположный смысл' },
      { key: 'r:2', lang: 'fa', fix: 'خداحافظ.', why: 'нет строки' },
    ]);
    expect(parseReview('no idea', { rows, langs: ['fa'] })).toBeNull();
  });

  it('asks to shorten lines too fast to read — the reference too — and leaves a continued line alone', () => {
    const marked = [
      { key: 'r:5~1', texts: { ru: 'Я хочу писать о важном, о политике и о выборах.', fa: 'می خوام بنویسم', en: 'I want to write.' }, shorten: { ru: 30 } },
      { key: 'r:5~2', texts: { ru: 'О том, что мне интересно.', fa: CONTINUES, en: 'Things I like.' } },
    ];
    const input = { reference: 'ru', langs: ['fa', 'en'], rows: marked, context: [], glossary: [], explainIn: 'ru' };
    const [system, user] = buildReviewMessages(input);
    expect(user.content).toContain('[1] {shorten ru ≤ 30} ru: Я хочу писать');
    expect(user.content).toContain('[2] ru: О том, что мне интересно. | fa: ↑ | en: Things I like.');
    expect(system.content).toContain('{shorten ru ≤ 38}');
    expect(system.content).toContain('"↑" means');
    const answer = '{"rows":[{"n":1,"ru":{"fix":"Хочу писать о политике.","why":"длинно"},"fa":"ok"},{"n":2,"fa":{"fix":"چیزی","why":"нет"},"ru":{"fix":"Другое.","why":"?"}}]}';
    expect(parseReview(answer, input)).toEqual([{ key: 'r:5~1', lang: 'ru', fix: 'Хочу писать о политике.', why: 'длинно' }]);

    // No reference line: only the marked line may change.
    const noRef = [{ key: 'o:2', texts: { ru: '', fa: 'یک جمله خیلی طولانی که نمی شود خواند', en: 'Hello there.' }, shorten: { fa: 20 } }];
    const reply = '{"rows":[{"n":1,"fa":{"fix":"جمله کوتاه","why":"длинно"},"en":{"fix":"Hi.","why":"?"}}]}';
    expect(parseReview(reply, { ...input, rows: noRef })).toEqual([{ key: 'o:2', lang: 'fa', fix: 'جمله کوتاه', why: 'длинно' }]);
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
