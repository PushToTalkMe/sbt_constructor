import { describe, expect, it } from 'vitest';
import { embedRtl, isVisualOrder, rewrap, splitBalanced, toLogicalOrder, usesVisualOrder, visibleLength } from '../src/core/text/layout';
import { fixMixedAlphabets, hasMixedAlphabets, toPersianLetters } from '../src/core/text/letters';

const RLE = '‫', PDF = '‬';

describe('line layout', () => {
  it('splits a long line into two balanced lines, preferring a break after punctuation', () => {
    const [a, b] = splitBalanced('I told you already, we are not going to the party tonight')!;
    expect(a).toBe('I told you already,');
    expect(b).toBe('we are not going to the party tonight');
  });

  it('never breaks inside a tag', () => {
    const parts = splitBalanced('<font color="#ffe066">short</font> words here and there')!;
    expect(parts[0]).toContain('<font color="#ffe066">');
  });

  it('breaks Chinese between characters, not before punctuation', () => {
    const [a, b] = splitBalanced('我们今天晚上一起去看电影吧，好不好？')!;
    expect(a + b).toBe('我们今天晚上一起去看电影吧，好不好？');
    expect(b.startsWith('，')).toBe(false);
  });

  it('rewraps three lines into two and keeps speakers apart', () => {
    const two = rewrap('This is a line\nthat was broken\ninto three parts', 42)!.split('\n');
    expect(two).toHaveLength(2);
    expect(two.join(' ')).toBe('This is a line that was broken into three parts');
    expect(rewrap('Short\none', 42)).toBe('Short one');
    expect(rewrap('- Are you coming\nwith us?\n- No.', 42)).toBe('- Are you coming with us?\n- No.');
    expect(rewrap('- Two speakers\n- both short\n- and a third', 42)).toBeNull();
  });

  it('returns null when the text cannot fit without shortening', () => {
    expect(rewrap('a'.repeat(30) + ' ' + 'b'.repeat(30) + ' ' + 'c'.repeat(30), 42)).toBeNull();
  });

  it('counts visible characters without tags and direction marks', () => {
    expect(visibleLength(`<i>${RLE}سلام${PDF}</i>`)).toBe(4);
  });
});

describe('right-to-left lines', () => {
  it('wraps a line in an embedding after leading tags', () => {
    expect(embedRtl('<i>سلام.</i>')).toBe(`<i>${RLE}سلام.${PDF}</i>`);
    expect(embedRtl('hello')).toBe('hello');
    expect(embedRtl(embedRtl('سلام.'))).toBe(`${RLE}سلام.${PDF}`);
  });

  it('recognises lines typed in visual order and converts them', () => {
    expect(isVisualOrder('فردا شب -', false)).toBe(true);
    expect(isVisualOrder('.سلام', false)).toBe(true);
    expect(isVisualOrder('...و بعد', false)).toBe(false);
    expect(isVisualOrder('- سلام.', false)).toBe(false);
    expect(toLogicalOrder('فردا شب -', false)).toBe(`${RLE}- فردا شب${PDF}`);
    expect(toLogicalOrder('.سلام', false)).toBe(`${RLE}سلام.${PDF}`);
    expect(toLogicalOrder('.سلام -', false)).toBe(`${RLE}- سلام.${PDF}`);
  });

  it('detects a whole file typed in visual order', () => {
    expect(usesVisualOrder(['.سلام', '?خوبی', '!برو', '.باشه', '.بله', 'نه'])).toBe(true);
    expect(usesVisualOrder(['سلام.', 'خوبی؟', 'برو!'])).toBe(false);
  });
});

describe('letters', () => {
  it('replaces Latin look-alikes inside Cyrillic words and back', () => {
    expect(fixMixedAlphabets('Знали бы Bы, Tак вот')).toBe('Знали бы Вы, Так вот');
    expect(fixMixedAlphabets('Hеllo')).toBe('Hello');
    expect(hasMixedAlphabets('Обычный текст and English')).toBe(false);
  });

  it('turns Arabic letter forms into Persian ones', () => {
    expect(toPersianLetters('ميدونستي كه ١٢')).toBe('میدونستی که ۱۲');
  });
});
