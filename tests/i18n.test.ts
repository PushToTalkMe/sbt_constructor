import { describe, expect, it } from 'vitest';
import { en } from '../src/shared/i18n/en';
import { ru } from '../src/shared/i18n/ru';

describe('interface texts', () => {
  it('every Russian text has an English one (empty texts may be shared)', () => {
    const missing = Object.entries(ru).filter(([key, text]) => text !== '' && key !== 'app.name' && !(key in en)).map(([key]) => key);
    expect(missing).toEqual([]);
  });

  it('English uses the same {placeholders}', () => {
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    const wrong = Object.entries(en).filter(([key, text]) => names(text!) !== names(ru[key as keyof typeof ru])).map(([key]) => key);
    expect(wrong).toEqual([]);
  });
});
