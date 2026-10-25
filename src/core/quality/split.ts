/**
 * A subtitle that cannot be laid out in two lines is shown as two subtitles one after another.
 * The cut goes between speakers, after a sentence or a clause, or — at worst — between words; the moment of the cut
 * is the same for every language of the row (the grid is shared), so each language is cut near the same share of its text.
 */
import { isDialogueLine } from '../formats/tags';
import { BIDI_MARKS_RE, embedRtl, mapLines, plainText, readingLength, rewrap, speakerParts, visibleLength } from '../text/layout';
import { SPLIT_GAP } from '../merge/grid';

export interface SplitTrack {
  id: string;
  text: string;
  /** Longest line and number of lines allowed. */
  line: number;
  maxLines: number;
  /** Characters per second a viewer reads in this language. */
  cps: number;
  /** The text does not fit as it is — this track is why the row is cut. */
  needs: boolean;
}

export interface SplitPlan {
  /** Moment of the cut, seconds. */
  at: number;
  /** Track id → text of the first and the second half ('' when the track has nothing there). */
  parts: Record<string, [string, string]>;
}

interface Cut {
  a: string[];
  b: string[];
  /** How natural the place is: 0 between speakers … 0.6 between two words. */
  cost: number;
}

interface Part {
  text: string;
  fits: boolean;
}

const SENTENCE_END_RE = /[.!?…؟。！？]["»”’)\]]*$/u;
const CLAUSE_END_RE = /[,;:،؛—–、，；：]["»”’)\]]*$/u;
const NO_SPACES_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const LEADING_DASH_RE = /^((?:<[^>]+>)*)[-–—]\s*/;
/** A cut must leave at least this much text on each side (a cut between speakers may leave less). */
const MIN_SIDE = 4;

/** Closes the tags still open at the end of `a` and opens them again at the start of `b`. */
function carryTags(a: string[], b: string[]): [string[], string[]] {
  const open: string[] = [];
  for (const m of a.join('\n').matchAll(/<(\/?)([ibu])>/gi)) {
    const name = m[2].toLowerCase();
    if (!m[1]) open.push(name);
    else { const at = open.lastIndexOf(name); if (at >= 0) open.splice(at, 1); }
  }
  if (!open.length || !a.length || !b.length) return [a, b];
  const close = [...open].reverse().map((n) => `</${n}>`).join('');
  const reopen = open.map((n) => `<${n}>`).join('');
  return [[...a.slice(0, -1), a[a.length - 1] + close], [reopen + b[0], ...b.slice(1)]];
}

/** Every place where the lines can be cut in two, with its cost. */
function cutsOf(lines: readonly string[]): Cut[] {
  const cuts: Cut[] = [];
  for (let k = 1; k < lines.length; k++) {
    const cost = isDialogueLine(lines[k]) ? 0 : SENTENCE_END_RE.test(plainText(lines[k - 1]).trimEnd()) ? 0.1 : 0.25;
    cuts.push({ a: lines.slice(0, k), b: lines.slice(k), cost });
  }
  lines.forEach((line, j) => {
    const cjk = !line.includes(' ') && NO_SPACES_RE.test(line);
    // Spaces inside a tag like <font color="…"> are no place to cut.
    const inTag: boolean[] = [];
    for (let i = 0, open = false; i < line.length; i++) {
      if (line[i] === '<') open = true;
      inTag[i] = open;
      if (line[i] === '>') open = false;
    }
    for (let i = 1; i < line.length; i++) {
      if (inTag[i] && line[i] !== '<') continue;
      let first: string, second: string;
      if (cjk) {
        if (/[\uDC00-\uDFFF]/.test(line[i]) || /^[、。，．！？：；）」』】〉》…]/u.test(line.slice(i))) continue;
        first = line.slice(0, i); second = line.slice(i);
      } else {
        if (line[i] !== ' ') continue;
        first = line.slice(0, i).trimEnd(); second = line.slice(i + 1).trimStart();
      }
      if (!first || !second) continue;
      const before = plainText(first).trimEnd();
      const cost = SENTENCE_END_RE.test(before) ? 0.15 : CLAUSE_END_RE.test(before) ? 0.3 : 0.6;
      cuts.push({ a: [...lines.slice(0, j), first], b: [second, ...lines.slice(j + 1)], cost });
    }
  });
  return cuts;
}

/** Lays one half out: keeps lines that already fit, otherwise wraps again; a lone speaker loses the dialogue dash. */
function layout(lines: readonly string[], t: SplitTrack, dialogue: boolean, embedded: boolean): Part {
  let out = [...lines];
  if (dialogue && speakerParts(out.join('\n')).length === 1) out[0] = out[0].replace(LEADING_DASH_RE, '$1');
  let text = out.join('\n');
  let fits = out.length <= t.maxLines && out.every((l) => visibleLength(l) <= t.line);
  if (!fits) {
    const wrapped = rewrap(text, t.line, t.maxLines);
    if (wrapped) { text = wrapped; fits = true; }
  }
  return { text: embedded ? mapLines(text, embedRtl) : text, fits };
}

interface Option {
  parts: [string, string];
  ratio: number;
  score: number;
}

/**
 * The ways to divide one track's text between the halves, best first. `target` is the share of the first half
 * (null for the track that decides it); `seconds` — how long each half is shown.
 */
function options(t: SplitTrack, target: number | null, seconds: readonly [number, number]): Option[] {
  const embedded = /[‫⁧]/.test(t.text);
  const lines = t.text.split('\n').map((l) => l.replace(BIDI_MARKS_RE, '').trim()).filter(Boolean);
  const dialogue = speakerParts(lines.join('\n')).length > 1;
  const total = Math.max(1, readingLength(lines.join('\n')));
  const tooFast = (chars: number, s: number) => chars / Math.max(s, 0.1) > t.cps;
  // First a rough score for every place (how natural, how balanced — lengths in plain characters, tags and all),
  // then the exact one and the layout only for the best few.
  const score = (cost: number, ra: number, rb: number) => {
    const ratio = ra / Math.max(1, ra + rb);
    const balance = target === null ? Math.abs(ratio - 0.5) : Math.abs(ratio - target) * 2.5;
    const fast = target === null ? 0 : (tooFast(ra, seconds[0]) ? 1 : 0) + (tooFast(rb, seconds[1]) ? 1 : 0);
    return { ratio, score: cost + balance + fast };
  };
  const rough = cutsOf(lines).map((cut) => {
    // In a dialogue the natural place is between the speakers.
    const cost = cut.cost + (dialogue && cut.cost > 0 ? 0.2 : 0);
    const la = cut.a.join(' ').length, lb = cut.b.join(' ').length;
    return { cut, cost, la, lb, rough: score(cost, la, lb).score };
  }).filter((x) => x.cut.cost === 0 || (x.la >= MIN_SIDE && x.lb >= MIN_SIDE)).sort((x, y) => x.rough - y.rough).slice(0, 6);
  const out: Option[] = [];
  for (const { cut, cost } of rough) {
    const [a, b] = carryTags(cut.a, cut.b);
    const ra = readingLength(a.join('\n')), rb = readingLength(b.join('\n'));
    if (cost > 0 && (ra < MIN_SIDE || rb < MIN_SIDE)) continue;
    const exact = score(cost, ra, rb);
    const pa = layout(a, t, dialogue, embedded), pb = layout(b, t, dialogue, embedded);
    out.push({ parts: [pa.text, pb.text], ratio: exact.ratio, score: exact.score + (pa.fits ? 0 : 1) + (pb.fits ? 0 : 1) });
  }
  // A line that fits and can be read in the first half stays whole there ("Посмотрим, посмотрим." in two helps nobody).
  if (target !== null) {
    const whole = layout(lines, t, false, embedded);
    out.push({ parts: [whole.text, ''], ratio: 1, score: (total < 30 ? 0.1 : 0.5) + (whole.fits ? 0 : 2) + (tooFast(total, seconds[0]) ? 1.5 : 0) });
  }
  return out.sort((x, y) => x.score - y.score);
}

/**
 * Where and how to cut the row in two; null when no track needs it, nothing can be cut,
 * or the halves would be shorter than `minDuration`.
 */
export function planSplit(tracks: readonly SplitTrack[], start: number, end: number, minDuration: number): SplitPlan | null {
  const duration = end - start;
  if (duration < 2 * minDuration + SPLIT_GAP) return null;
  const needing = tracks.filter((t) => t.needs && t.text.trim());
  if (!needing.length) return null;
  const primary = needing.reduce((a, b) => (readingLength(b.text) > readingLength(a.text) ? b : a));
  const best = options(primary, null, [duration, duration])[0];
  if (!best) return null;
  const edge = (minDuration + SPLIT_GAP / 2) / duration;
  const share = Math.min(1 - edge, Math.max(edge, best.ratio));
  const at = Math.round((start + share * duration) * 1000) / 1000;
  const seconds: [number, number] = [at - start - SPLIT_GAP / 2, end - at - SPLIT_GAP / 2];
  const parts: Record<string, [string, string]> = {};
  for (const t of tracks) {
    if (t === primary) parts[t.id] = best.parts;
    else if (!t.text.trim()) parts[t.id] = ['', ''];
    else parts[t.id] = options(t, share, seconds)[0]?.parts ?? [t.text, ''];
  }
  return { at, parts };
}
