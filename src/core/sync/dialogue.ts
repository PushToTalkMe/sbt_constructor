/**
 * Which cues carry spoken dialogue. On-screen captions, translator credits and sound notes
 * are timed arbitrarily by each translator, so they must not drive synchronisation.
 */

const AD_RE = /(www\.|https?:\/\/|\.com\b|\.ru\b|\.ir\b|\.org\b|\.net\b|@[\w-]+\.\w+|subtitle|subs?\s*by|translated\s+by|перевод(?:ч|\s+выполн)|субтитры\s+(?:сделал|подготов)|زيرنويس|زیرنویس|ترجمه|ارائه)/i;
const ITALIC_ONLY_RE = /^\s*<i>[\s\S]*<\/i>\s*$/i;
const BRACKETED_RE = /^\s*[([{（【][^)\]}）】]*[)\]}）】]\s*[:：]?/;
const MUSIC_RE = /^[\s♪♫#*]+$|^\s*[♪♫]/;

/** Translator credits, ads and site addresses — usually removed entirely. */
export function isCredit(text: string): boolean {
  return AD_RE.test(text);
}

/** True for cues that are not spoken lines: credits, captions in italics, "(sign)"-style notes, music. */
export function isNonDialogue(text: string): boolean {
  const plain = text.trim();
  if (!plain) return true;
  return isCredit(plain) || ITALIC_ONLY_RE.test(plain) || BRACKETED_RE.test(plain) || MUSIC_RE.test(plain);
}
