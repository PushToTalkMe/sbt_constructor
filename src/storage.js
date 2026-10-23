// Draft autosave. Storage may be unavailable (private mode, blocked site data) — never throw.
const DRAFT_KEY = 'caprini.draft.v2';
const THEME_KEY = 'caprini.theme';

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

export function loadDraft() {
  try {
    const parsed = JSON.parse(read(DRAFT_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export const saveDraft = (values) => write(DRAFT_KEY, JSON.stringify(values));
export const clearDraft = () => write(DRAFT_KEY, null);

export const loadTheme = () => read(THEME_KEY);
export const saveTheme = (theme) => write(THEME_KEY, theme);
