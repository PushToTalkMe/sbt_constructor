/**
 * Which cues carry spoken dialogue. On-screen captions, translator credits and sound notes
 * are timed arbitrarily by each translator, so they must not drive synchronisation.
 */
import { normalizeTags } from '../formats/tags';

/** Addresses and signature phrases: an ad wherever it is. */
const STRONG_AD_RE = /(www\.|https?:\/\/|\.com\b|\.ru\b|\.ir\b|\.org\b|\.net\b|@[\w-]+\.\w+|subs?\s*by|translated\s+by|перевод\s+выполн|субтитры\s+(?:сделал|подготов))/i;
/** Words that also occur in dialogue ("translate it for me"): enough to keep a cue out of synchronisation. */
const WEAK_AD_RE = /(subtitle|переводч|زيرنويس|زیرنویس|ترجمه|ارائه)/i;
/**
 * A translator's signature built from such words — "Subtitles: …", "Переводчик — …", "زیرنویس از …" (subtitles by),
 * "ارائه ای از …" (presented by), "کاری بود از …" (a work by), "تیم ترجمه" (translation team).
 */
const CREDIT_PHRASE_RE = /(subtitles?\s*(?:by|[:—–-])|subtitled\s+by|translation\s*(?:by|:)|переводч[а-яё]*\s*[:—–-]|перевод\s*[:—–-]|субтитры\s*[:—–-]|(?:زيرنويس|زیرنویس|ترجمه|ارائه|کاری|كاري|کاري)\s*(?:‌?ا[یي])?\s*(?:بود\s*)?از(?:\s|$)|ت[یي]م\s+ترجمه)/i;
const AD_RE = new RegExp(`${STRONG_AD_RE.source}|${WEAK_AD_RE.source}`, 'i');
/** Share of the film at each end where translators put their credits. */
const CREDITS_EDGE = 0.1;
const ITALIC_ONLY_RE = /^\s*<i>[\s\S]*<\/i>\s*$/i;
const BRACKETED_RE = /^\s*[([{（【][^)\]}）】]*[)\]}）】]\s*[:：]?/;
const MUSIC_RE = /^[\s♪♫#*]+$|^\s*[♪♫]/;

/** Translator credits, ads and site addresses — usually removed entirely. */
export function isCredit(text: string): boolean {
  return AD_RE.test(text);
}

/**
 * Credits that may be removed: addresses anywhere; a signature phrase only near the start or the end of the film
 * (`position` is 0…1 through the film). A line of dialogue that just mentions a translation always stays.
 */
export function isRemovableCredit(text: string, position: number): boolean {
  if (STRONG_AD_RE.test(text)) return true;
  return CREDIT_PHRASE_RE.test(text) && (position < CREDITS_EDGE || position > 1 - CREDITS_EDGE);
}

/** True for cues that are not spoken lines: credits, captions in italics, "(sign)"-style notes, music. */
export function isNonDialogue(text: string): boolean {
  // "<\i>" is a closing tag too; "{\an8}" (position) is no bracketed note.
  const plain = normalizeTags(text).replace(/\{\\[^{}]*\}/g, '').trim();
  if (!plain) return true;
  return isCredit(plain) || ITALIC_ONLY_RE.test(plain) || BRACKETED_RE.test(plain) || MUSIC_RE.test(plain);
}
