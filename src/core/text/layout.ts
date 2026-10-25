/**
 * How subtitle text sits on screen: visible length (without tags and direction marks),
 * balanced two-line wrapping, and direction marks for right-to-left lines.
 */
import { isDialogueLine, stripTags, TAG_RE } from '../formats/tags';

/** Invisible direction marks: LRM, RLM, embeddings (LRE…RLO, PDF), isolates. */
export const BIDI_MARKS_RE = /[‎‏‪-‮⁦-⁩]/g;
const BIDI_MARK_RE = /[‎‏‪-‮⁦-⁩]/;
const EMBEDDINGS_RE = /[‪-‮⁦-⁩]/g;

export const plainText = (text: string) => stripTags(text).replace(BIDI_MARKS_RE, '');
export const visibleLength = (text: string) => [...plainText(text)].length;
/** Characters a viewer reads (spaces count, line breaks do not). */
export const readingLength = (text: string) => [...plainText(text).replace(/\n/g, '')].length;

export const mapLines = (text: string, fn: (line: string) => string) => text.split('\n').map(fn).join('\n');

// ---------------------------------------------------------------- wrapping

/** Scripts written without spaces between words: a line may break between any two characters. */
const NO_SPACES_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** Never start a line with these. */
const NO_LINE_START_RE = /^[、。，．！？：；）」』】〉》…,.!?:;)\]»”’]/u;
const BREAK_AFTER_RE = /[,.;:!?،؛…—–]$/u;

/**
 * Splits a line into two lines of similar length; null when there is no place to break.
 * A break after punctuation wins over a slightly better balance; breaks that keep both lines within `maxLine` win over all others.
 */
export function splitBalanced(line: string, maxLine = Infinity): [string, string] | null {
  const n = line.length;
  const cjk = !line.includes(' ') && NO_SPACES_RE.test(line);
  // inTag[i]: the character belongs to a tag like <font color="…">, whose spaces are no place to break.
  const inTag: boolean[] = [];
  for (let i = 0, open = false; i < n; i++) {
    if (line[i] === '<') open = true;
    inTag[i] = open;
    if (line[i] === '>') open = false;
  }
  // vis[i]: visible characters in line.slice(0, i) — counted once, so every break is measured in constant time.
  const hidden = new Uint8Array(n);
  for (const m of line.matchAll(TAG_RE)) hidden.fill(1, m.index, m.index + m[0].length);
  const vis = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    const c = line.charCodeAt(i);
    const shown = !hidden[i] && !(c >= 0xdc00 && c <= 0xdfff) && !BIDI_MARK_RE.test(line[i]);
    vis[i + 1] = vis[i] + (shown ? 1 : 0);
  }
  const total = vis[n];
  const visibleAt = (i: number) => !hidden[i] && vis[i + 1] > vis[i];
  const lastVisible = (end: number) => { let p = end - 1; while (p >= 0 && (!visibleAt(p) || /\s/.test(line[p]))) p--; return p; };
  const firstVisible = (from: number) => { let p = from; while (p < n && !visibleAt(p)) p++; return p; };
  let best: [number, number, number] | null = null, bestScore = Infinity; // [end of first, start of second]
  for (let i = 1; i < n; i++) {
    const ch = line[i];
    if (inTag[i] && ch !== '<') continue;
    let j: number, k: number;
    if (cjk) {
      if (/[\uDC00-\uDFFF]/.test(ch)) continue; // inside a surrogate pair
      j = i; k = i;
      if (NO_LINE_START_RE.test(line[firstVisible(i)] ?? '')) continue;
    } else {
      if (ch !== ' ') continue;
      j = i; while (j > 0 && /\s/.test(line[j - 1])) j--;
      k = i + 1; while (k < n && /\s/.test(line[k])) k++;
    }
    const a = vis[j], b = total - vis[k];
    if (!a || !b) continue;
    // Balanced lines; a break after punctuation is worth some imbalance; slightly prefer a longer bottom line.
    // A second line starting with a dash would look like another speaker.
    const p = lastVisible(j), q = firstVisible(k);
    const afterPunct = p >= 0 && BREAK_AFTER_RE.test(line[p]);
    const dash = /[-–—]/.test(line[q] ?? '') && /\s/.test(line[firstVisible(q + 1)] ?? '');
    const score = Math.abs(a - b) - (afterPunct ? total * 0.35 : 0) - (b >= a ? 0.5 : 0) + (dash ? 500 : 0) + (a > maxLine || b > maxLine ? 1000 : 0);
    if (score < bestScore) { bestScore = score; best = [j, k, i]; }
  }
  if (!best) return null;
  return cjk ? [line.slice(0, best[2]), line.slice(best[2])] : [line.slice(0, best[0]), line.slice(best[1])];
}

/** Text split by speakers: a line starting a new speaker ("- …") begins a part, other lines continue the current one. */
export function speakerParts(text: string): string[] {
  const parts: string[] = [];
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (!parts.length || isDialogueLine(line)) parts.push(line);
    else parts[parts.length - 1] += ` ${line}`;
  }
  return parts;
}

/**
 * Lays text out again in at most `maxLines` lines of at most `maxLine` characters.
 * Speakers of a dialogue keep their own lines. Returns null when that is impossible without shortening the text.
 */
export function rewrap(text: string, maxLine: number, maxLines = 2): string | null {
  const embedded = /[‫⁧]/.test(text);
  const speakers = speakerParts(text.replace(EMBEDDINGS_RE, ''));
  if (!speakers.length) return null;
  const tidy = (l: string) => l.replace(/<\/i>\s+<i>/gi, ' ').replace(/\s{2,}/g, ' ');
  const fits = (l: string) => visibleLength(l) <= maxLine;
  let out: string[] | null;
  if (speakers.length > 1) {
    out = speakers.length <= maxLines && speakers.every(fits) ? speakers.map(tidy) : null;
  } else {
    const one = tidy(speakers[0]);
    if (fits(one)) out = [one];
    else {
      const two = maxLines >= 2 ? splitBalanced(one, maxLine) : null;
      out = two && two.every(fits) ? two : null;
    }
  }
  if (!out) return null;
  return (embedded ? out.map(embedRtl) : out).join('\n');
}

// ---------------------------------------------------------------- right-to-left

export const RTL_LETTER_RE = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/u;
const STARTS_RTL_MARK_RE = /^(?:<[^>]+>)*[‫‏⁧‮]/;
const EDGE_TAGS_RE = /^((?:<[^/][^>]*>)*)([\s\S]*?)((?:<\/[^>]+>)*)$/;

/**
 * Wraps a right-to-left line in an RLE…PDF embedding, so punctuation at its ends lands on the correct side
 * in every player — also in those that lay lines out left to right.
 */
export function embedRtl(line: string): string {
  if (!RTL_LETTER_RE.test(line) || STARTS_RTL_MARK_RE.test(line)) return line;
  const [, open, body, close] = EDGE_TAGS_RE.exec(line)!;
  return `${open}‫${body.replace(EMBEDDINGS_RE, '')}‬${close}`;
}

/** A full stop typed before the word (".سلام"), but not an ellipsis that continues a sentence ("...و بعد"). */
const VISUAL_LEAD_RE = /^(?!\.\.)([.!?؟،؛:]+)(?=[\p{Script=Arabic}\p{Script=Hebrew}])/u;
const VISUAL_LEAD_ANY_RE = /^([.!?؟،؛:…]+)\s*(?=\S)/u;
const VISUAL_DASH_RE = /(?<=[\p{Script=Arabic}\p{Script=Hebrew}][^\p{L}]*)\s*[-–—]\s*$/u;

/**
 * Lines typed in "visual" order for players without bidi support: ".سلام" (the full stop typed first)
 * or "سلام -" (the dialogue dash typed last). `trackUsesVisualOrder` also treats a leading "…" that way.
 */
export function isVisualOrder(line: string, trackUsesVisualOrder: boolean): boolean {
  const body = EDGE_TAGS_RE.exec(line.replace(BIDI_MARKS_RE, ''))![2].trim();
  if (!RTL_LETTER_RE.test(body)) return false;
  return VISUAL_DASH_RE.test(body) || (trackUsesVisualOrder ? VISUAL_LEAD_ANY_RE : VISUAL_LEAD_RE).test(body);
}

/** ".سلام" → "سلام.", "سلام -" → "- سلام", then embedded so it shows right everywhere. */
export function toLogicalOrder(line: string, trackUsesVisualOrder: boolean): string {
  const [, open, raw, close] = EDGE_TAGS_RE.exec(line.replace(BIDI_MARKS_RE, ''))!;
  let body = raw.trim();
  const dash = VISUAL_DASH_RE.exec(body);
  if (dash) body = body.slice(0, dash.index).trimEnd();
  const lead = (trackUsesVisualOrder ? VISUAL_LEAD_ANY_RE : VISUAL_LEAD_RE).exec(body);
  if (lead) body = body.slice(lead[0].length).trimStart() + lead[1];
  return embedRtl(`${open}${dash ? '- ' : ''}${body}${close}`);
}

/** Track-wide hint: most punctuated lines start with the full stop → the whole file is typed in visual order. */
export function usesVisualOrder(lines: readonly string[]): boolean {
  let lead = 0, trail = 0;
  for (const line of lines) {
    const p = plainText(line).trim();
    if (!RTL_LETTER_RE.test(p)) continue;
    if (/^[.!?؟]/.test(p)) lead++;
    if (/[.!?؟]$/.test(p)) trail++;
  }
  return lead >= 5 && lead > trail;
}
