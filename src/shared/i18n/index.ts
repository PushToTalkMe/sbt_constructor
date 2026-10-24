import { create } from 'zustand';
import { en } from './en';
import { ru, type MessageKey } from './ru';

export type UiLang = 'ru' | 'en';
export type { MessageKey };

const STORE_KEY = 'subconstructor.uiLang';
const dictionaries: Record<UiLang, Partial<Record<MessageKey, string>>> = { ru, en };

function initialLang(): UiLang {
  try {
    const saved = localStorage.getItem(STORE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch { /* storage unavailable */ }
  return typeof navigator !== 'undefined' && !navigator.language.toLowerCase().startsWith('ru') ? 'en' : 'ru';
}

interface I18nState {
  lang: UiLang;
  setLang: (lang: UiLang) => void;
}

export const useI18n = create<I18nState>((set) => ({
  lang: initialLang(),
  setLang: (lang) => {
    try { localStorage.setItem(STORE_KEY, lang); } catch { /* ignore */ }
    document.documentElement.lang = lang;
    set({ lang });
  },
}));

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

export function translate(lang: UiLang, key: MessageKey, params?: Record<string, string | number>): string {
  const template = dictionaries[lang][key] ?? ru[key] ?? key;
  return params ? template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`)) : template;
}

/** Hook: `const t = useT(); t('tab.files')`. */
export function useT(): Translate {
  const lang = useI18n((s) => s.lang);
  return (key, params) => translate(lang, key, params);
}
