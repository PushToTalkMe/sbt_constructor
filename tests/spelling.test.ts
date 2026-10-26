import { describe, expect, it } from 'vitest';
import { withTiming } from '../src/core/merge/grid';
import type { Track } from '../src/core/model/types';
import { checkQuality, DEFAULT_QA } from '../src/core/quality/check';
import { replaceWord, spellKeys, spellTokens, verdictOf } from '../src/core/text/spelling';
import { buildProofMessages, isCorrection, parseProof } from '../src/core/translate/proofread';
import { makeSpellCheck } from '../src/features/spelling/store';

const WORDS = new Set(['привет', 'как', 'дела', 'одиннадцатый', 'торговать', 'психиатру', 'кто', 'что', 'зеленом', 'дом', 'мой', 'мужское', 'поиграл', 'подыграл']);
const correct = (w: string) => WORDS.has(w);
const ALPHABET = [...'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'];

describe('which words are asked about', () => {
  it('skips names, capitals, short words, other alphabets and stuttering', () => {
    const keys = spellTokens('Энди, превет! NASA и ох, Ben — ням-нямка, одевaйся', 'ru').map((t) => t.key);
    expect(keys).toEqual(['превет', 'одевайся']);
  });

  it('looks words up in their plain form: no stress marks, Latin look-alikes fixed', () => {
    expect(spellKeys('прове́рка и cамого', 'ru')).toEqual(['проверка', 'самого']);
  });

  it('checks no language written without spaces', () => {
    expect(spellTokens('你好世界', 'zh-Hans')).toEqual([]);
  });
});

describe('the verdict', () => {
  it('a word one letter away from a known one is a typo', () => {
    expect(verdictOf('превет', correct, ALPHABET)).toBe('typo'); // wrong letter
    expect(verdictOf('одинадцатый', correct, ALPHABET)).toBe('typo'); // missing letter
    expect(verdictOf('тоговать', correct, ALPHABET)).toBe('typo');
    expect(verdictOf('мужсое', correct, ALPHABET)).toBe('typo');
    expect(verdictOf('подиграл', correct, ALPHABET)).toBe('typo');
    expect(verdictOf('првиет', correct, ALPHABET)).toBe('typo'); // swapped letters
    expect(verdictOf('приввет', correct, ALPHABET)).toBe('typo'); // extra letter
  });

  it('a word far from every known one is only unknown (slang, a name)', () => {
    expect(verdictOf('гарнирчик', correct, ALPHABET)).toBe('unknown');
  });

  it('accepts particles with a hyphen and the "е" spelling of "ё"', () => {
    expect(verdictOf('кто-то', correct, ALPHABET)).toBe('ok');
    expect(verdictOf('что-нибудь', correct, ALPHABET)).toBe('ok');
    expect(verdictOf('зелёном', correct, ALPHABET)).toBe('ok');
  });
});

describe('suggestions put in', () => {
  it('replaces the whole word only and keeps a capital', () => {
    expect(replaceWord('Превет, превет!', 'Превет', 'привет')).toBe('Привет, превет!');
    expect(replaceWord('Это превет и приветик', 'превет', 'привет')).toBe('Это привет и приветик');
  });
});

describe('what the screens report', () => {
  const track = (id: string, texts: string[]): Track => ({
    id, fileName: `${id}.srt`, format: 'srt', lang: 'ru', dir: 'ltr', encoding: 'utf-8', encodingConfidence: 1,
    cues: texts.map((text, i) => ({ id: i + 1, start: i * 3, end: i * 3 + 2, text })),
  });
  const verdicts = { ru: { превет: 'typo', кароче: 'typo', мой: 'ok', дом: 'ok' } as const };

  it('a word used three times is meant; ignored words and glossary names are never reported', () => {
    const tr = track('a', ['превет мой дом', 'кароче', 'кароче', 'кароче']);
    const check = makeSpellCheck([tr], {}, verdicts, {}, [])!;
    expect(check.words('a', 'превет мой дом')).toEqual(['превет']);
    expect(check.words('a', 'кароче')).toEqual([]);
    expect(makeSpellCheck([tr], {}, verdicts, { ru: ['превет'] }, [])!.words('a', 'превет')).toEqual([]);
    expect(makeSpellCheck([tr], {}, verdicts, {}, [{ terms: { ru: 'Превет', en: 'Prevet' } } as never])!.words('a', 'превет')).toEqual([]);
  });

  it('possible typos are "info" issues without an automatic fix', () => {
    const a = track('a', ['превет мой дом', 'мой дом']);
    const grid = a.cues.map((c, i) => ({ key: `r:${i}`, start: c.start, end: c.end, ref: { id: c.id, start: c.start, end: c.end, text: c.text }, cells: {}, status: 'refOnly' as const }));
    const check = makeSpellCheck([a], {}, verdicts, {}, [])!;
    const issues = checkQuality({
      rows: withTiming(grid as never, {}), tracks: [a], textOf: (r, id) => (id === 'a' ? (r as { ref: { text: string } }).ref.text : ''),
      settings: DEFAULT_QA, typos: check.words,
    }).filter((i) => i.kind === 'spelling');
    expect(issues).toEqual([{ kind: 'spelling', rowKey: 'r:0', trackId: 'a', info: { words: 'превет' } }]);
  });
});

describe('proofreading by the model', () => {
  const lines = [
    { key: 'r:1', text: 'Превет, как дела?', suspects: ['Превет'] },
    { key: 'r:2', text: 'Я не знаю что сказать.' },
    { key: 'r:3', text: '<i>Мы идём домой.</i>' },
  ];

  it('marks the dictionary\'s suspects and keeps the rules stable', () => {
    const [system, user] = buildProofMessages({ lang: 'ru', lines, names: ['Энди', 'Бен'], explainIn: 'ru' });
    expect(user.content).toContain('[1] {check: Превет} Превет, как дела?');
    expect(user.content).toContain('[3] <i>Мы идём домой.</i>');
    expect(user.content).toContain('Энди, Бен');
    expect(system.content).toBe(buildProofMessages({ lang: 'ru', lines: lines.slice(1), names: [], explainIn: 'ru' })[0].content);
  });

  it('takes corrections and refuses rewrites', () => {
    const answer = '```json\n{"fixes":[{"n":1,"fix":"Привет, как дела?","why":"опечатка: превет → привет"},'
      + '{"n":2,"fix":"Я не знаю, что сказать.","why":"запятая"},{"n":3,"fix":"Мы все вместе отправляемся к себе домой.","why":"стиль"}]}\n```';
    const got = parseProof(answer, { lines })!;
    expect(got.fixes).toEqual([
      { key: 'r:1', fix: 'Привет, как дела?', why: 'опечатка: превет → привет' },
      { key: 'r:2', fix: 'Я не знаю, что сказать.', why: 'запятая' },
    ]);
    expect(got.rejected).toBe(1);
    expect(parseProof('Sorry, I cannot help.', { lines })).toBeNull();
    expect(parseProof('{"fixes":[]}', { lines })).toEqual({ fixes: [], rejected: 0 });
  });

  it('a correction changes a few characters', () => {
    expect(isCorrection('Превет, как дела?', 'Привет, как дела?')).toBe(true);
    expect(isCorrection('Как дела?', 'Как дела?')).toBe(false);
    expect(isCorrection('Как дела?', 'Ну и как твои дела сегодня?')).toBe(false);
  });
});
