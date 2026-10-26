/**
 * Quality checks on exactly what will be exported: every track on the common grid, with the user's edits.
 * Each issue says what is wrong and, when it can be fixed automatically, how.
 * Timing fixes change the row for all languages at once — the grid is shared.
 */
import { normalizeTags } from '../formats/tags';
import type { TextOf } from '../merge/export';
import { splitRoot, type GridRow } from '../merge/grid';
import type { Direction, Track } from '../model/types';
import { isRemovableCredit } from '../sync/dialogue';
import { isVisualOrder, mapLines, plainText, readingLength, rewrap, toLogicalOrder, usesVisualOrder, visibleLength } from '../text/layout';
import { fixMixedAlphabets, hasArabicForms, hasMixedAlphabets, toPersianLetters } from '../text/letters';
import { hasTerm, type GlossaryEntry } from '../translate/glossary';
import { planSplit, type SplitPlan, type SplitTrack } from './split';

export interface QaSettings {
  /** Characters per line; limits for Chinese, Japanese and Korean are scaled from it. */
  maxLineChars: number;
  maxLines: number;
  /** Reading speed, characters per second. */
  maxCps: number;
  /** Shortest time on screen, seconds. */
  minDuration: number;
}

export const DEFAULT_QA: QaSettings = { maxLineChars: 42, maxLines: 2, maxCps: 20, minDuration: 0.8 };

export type IssueKind =
  | 'credits' | 'overlap' | 'tooShort' | 'cps' | 'lineLength' | 'tooManyLines'
  | 'rtlOrder' | 'arabicLetters' | 'mixedAlphabets' | 'tags' | 'spaces' | 'spelling' | 'glossary' | 'missing';

export type Severity = 'error' | 'warn' | 'info';

/** Display order, most serious first. */
export const ISSUE_KINDS: readonly IssueKind[] = [
  'credits', 'overlap', 'tooShort', 'cps', 'lineLength', 'tooManyLines', 'rtlOrder', 'arabicLetters', 'mixedAlphabets', 'tags', 'spaces', 'spelling', 'glossary', 'missing',
];

export const SEVERITY: Readonly<Record<IssueKind, Severity>> = {
  credits: 'error', overlap: 'error',
  tooShort: 'warn', cps: 'warn', lineLength: 'warn', tooManyLines: 'warn', rtlOrder: 'warn', arabicLetters: 'warn', mixedAlphabets: 'warn', tags: 'warn',
  spaces: 'info', spelling: 'info', glossary: 'info', missing: 'info',
};

export type Fix =
  | { kind: 'text'; text: string }
  /** `also`: neighbours that give this row some of their spare time. */
  | { kind: 'timing'; start: number; end: number; also?: Array<{ rowKey: string; start: number; end: number }> }
  /** The row becomes two subtitles: cut at `at`, each track's text divided between them. */
  | { kind: 'split'; at: number; parts: Record<string, [string, string]> };

export interface Issue {
  kind: IssueKind;
  rowKey: string;
  /** Absent for issues of the row's timing, which all tracks share. */
  trackId?: string;
  /** Values for the message, e.g. { n: 48, max: 42 }. */
  info?: Record<string, string | number>;
  fix?: Fix;
}

export interface QaInput {
  rows: readonly GridRow[];
  tracks: readonly Track[];
  textOf: TextOf;
  settings: QaSettings;
  glossary?: readonly GlossaryEntry[];
  /** Possible typos in a track's text (from its spelling dictionary); absent when no dictionary is loaded. */
  typos?: (trackId: string, text: string) => readonly string[];
}

/** Gap kept between two subtitles when a timing is stretched (two frames). */
const MIN_GAP = 0.08;
const round = (x: number) => Math.round(x * 1000) / 1000;

/** Denser scripts: shorter lines, fewer characters per second. Scaled with the user's settings. */
const DENSE: Record<string, { line: number; cps: number }> = { ja: { line: 13, cps: 4 }, zh: { line: 16, cps: 9 }, ko: { line: 16, cps: 12 } };

export function limitsFor(lang: string, s: QaSettings): { line: number; cps: number } {
  const d = DENSE[lang.split('-')[0]];
  if (!d) return { line: s.maxLineChars, cps: s.maxCps };
  return { line: Math.round((d.line * s.maxLineChars) / DEFAULT_QA.maxLineChars), cps: (d.cps * s.maxCps) / DEFAULT_QA.maxCps };
}

// ---------------------------------------------------------------- text checks

interface Cell {
  lang: string;
  dir: Direction;
  line: number;
  maxLines: number;
  /** The track is typed in visual order (see core/text/layout). */
  visual: boolean;
  /** Where the row is in the film, 0…1 (credit words count only near the ends). */
  position: number;
}

type Info = Record<string, string | number>;

/** A credit line that goes on in the next one: "Subtitles by" / "زيرنويس از" + the name below. */
const CREDIT_CONTINUES_RE = /(?:\bby|\bот|از|:|-)\s*$/iu;

/** Removes credit lines (and the name line after "…by"), keeping dialogue that shares the cue. */
function removeCredits(text: string, position: number): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isRemovableCredit(plainText(lines[i]), position)) { out.push(lines[i]); continue; }
    if (CREDIT_CONTINUES_RE.test(plainText(lines[i]))) i++;
  }
  return out.join('\n');
}

function tidySpaces(text: string, c: Cell): string {
  return text.split('\n').map((l) => {
    let x = l.replace(/[ \t ]{2,}/g, ' ').trim();
    // French puts a space before ? ! : ; — elsewhere it is a typo.
    if (c.dir === 'ltr' && !c.lang.startsWith('fr')) x = x.replace(/ +([,!?:;])/g, '$1').replace(/ +\.(?!\.)/g, '.');
    return x;
  }).filter(Boolean).join('\n');
}

const lineCount = (text: string) => text.split('\n').filter((l) => l.trim()).length;
const longestLine = (text: string) => Math.max(0, ...text.split('\n').map(visibleLength));

/** Text checks in the order fixes are applied. */
const TEXT_CHECKS: ReadonlyArray<{ kind: IssueKind; test: (text: string, c: Cell) => Info | null; fix: (text: string, c: Cell) => string | null }> = [
  { kind: 'credits', test: (t, c) => (isRemovableCredit(plainText(t), c.position) ? {} : null), fix: (t, c) => removeCredits(t, c.position) },
  { kind: 'arabicLetters', test: (t, c) => (c.lang === 'fa' && hasArabicForms(t) ? {} : null), fix: toPersianLetters },
  { kind: 'mixedAlphabets', test: (t) => (hasMixedAlphabets(t) ? {} : null), fix: fixMixedAlphabets },
  { kind: 'tags', test: (t) => (normalizeTags(t) !== t ? {} : null), fix: (t) => normalizeTags(t) },
  { kind: 'spaces', test: (t, c) => (tidySpaces(t, c) !== t ? {} : null), fix: tidySpaces },
  {
    kind: 'rtlOrder',
    test: (t, c) => (c.dir === 'rtl' && t.split('\n').some((l) => isVisualOrder(l, c.visual)) ? {} : null),
    fix: (t, c) => mapLines(t, (l) => (isVisualOrder(l, c.visual) ? toLogicalOrder(l, c.visual) : l)),
  },
  {
    kind: 'lineLength',
    test: (t, c) => { const n = longestLine(t); return n > c.line ? { n, max: c.line } : null; },
    fix: (t, c) => rewrap(t, c.line, c.maxLines),
  },
  {
    kind: 'tooManyLines',
    test: (t, c) => { const n = lineCount(t); return n > c.maxLines ? { n, max: c.maxLines } : null; },
    fix: (t, c) => rewrap(t, c.line, c.maxLines),
  },
];

// ---------------------------------------------------------------- whole check

interface Prepared {
  /** Rows that end up in at least one file (some track has text). */
  live: GridRow[];
  texts: Map<string, string>[];
  /** The cell of a track in the i-th live row. */
  cellAt(trackId: string, i: number): Cell;
}

function prepare({ rows, tracks, textOf, settings }: QaInput): Prepared {
  const live: GridRow[] = [];
  const texts: Map<string, string>[] = [];
  for (const row of rows) {
    const m = new Map(tracks.map((t) => [t.id, textOf(row, t.id).trim()]));
    if ([...m.values()].some(Boolean)) { live.push(row); texts.push(m); }
  }
  const byTrack = new Map(tracks.map((t): [string, Omit<Cell, 'position'>] => {
    const lines = t.dir === 'rtl' ? texts.flatMap((m) => (m.get(t.id) ?? '').split('\n')) : [];
    return [t.id, { lang: t.lang, dir: t.dir, line: limitsFor(t.lang, settings).line, maxLines: settings.maxLines, visual: usesVisualOrder(lines) }];
  }));
  const first = live[0]?.start ?? 0;
  const span = Math.max(1, (live[live.length - 1]?.end ?? 0) - first);
  return { live, texts, cellAt: (trackId, i) => ({ ...byTrack.get(trackId)!, position: (live[i].start - first) / span }) };
}

/** Seconds a viewer needs for each live row: the shortest time on screen, and reading time in every language. */
function readingNeeds({ live, texts, cellAt }: Prepared, tracks: readonly Track[], settings: QaSettings, trackIds?: ReadonlySet<string>): number[] {
  return live.map((_, i) => {
    let need = settings.minDuration;
    for (const track of tracks) {
      if (trackIds && !trackIds.has(track.id)) continue;
      const text = texts[i].get(track.id)!;
      if (text && !isRemovableCredit(plainText(text), cellAt(track.id, i).position)) need = Math.max(need, readingLength(text) / limitsFor(track.lang, settings).cps);
    }
    return need;
  });
}

/** A subtitle may appear this much before its speech, taking time the previous subtitle does not need… */
const MAX_LEAD = 1;
/** …and the next subtitle may appear this much after its speech to leave time for this one. */
const MAX_DELAY = 0.5;

interface Span { start: number; end: number }

/**
 * Times that show row `i` for `want` seconds: first the free pause after and before it, then the time the previous
 * subtitle does not need, then a little of the next one. Neighbours keep the time they need themselves (`needs`).
 * May give less than wanted; null when nothing can change.
 */
function fitRow(i: number, want: number, times: readonly Span[], original: readonly Span[], needs: readonly number[]): Span & { prevEnd?: number; nextStart?: number } | null {
  let { start, end } = times[i];
  if (end - start >= want - 0.001) return null;
  const prev = times[i - 1], next = times[i + 1];
  end = Math.min(next ? Math.max(end, next.start - MIN_GAP) : start + want, start + want);
  if (end - start < want) start = Math.max(prev ? Math.min(start, prev.end + MIN_GAP) : 0, end - want);
  let prevEnd: number | undefined, nextStart: number | undefined;
  if (end - start < want - 0.001 && prev) {
    const s = Math.max(prev.start + needs[i - 1] + MIN_GAP, original[i].start - MAX_LEAD, end - want);
    if (s < start - 0.001) {
      start = s;
      if (s - MIN_GAP < prev.end) prevEnd = s - MIN_GAP;
    }
  }
  if (end - start < want - 0.001 && next) {
    const e = Math.min(next.end - needs[i + 1], original[i + 1].start + MAX_DELAY) - MIN_GAP;
    const capped = Math.min(e, start + want);
    if (capped > end + 0.001) { end = capped; nextStart = capped + MIN_GAP; }
  }
  if (Math.abs(start - times[i].start) < 0.0005 && Math.abs(end - times[i].end) < 0.0005) return null;
  return { start, end, prevEnd, nextStart };
}

const fitsLayout = (text: string, c: Cell) => lineCount(text) <= c.maxLines && longestLine(text) <= c.line;

/** Every text fix of the given kinds applied one after another (e.g. Arabic letters, then line wrapping). */
function fixedText(text: string, cell: Cell, kinds?: ReadonlySet<IssueKind>): string {
  for (const check of TEXT_CHECKS) {
    if ((kinds && !kinds.has(check.kind)) || !check.test(text, cell)) continue;
    const fixed = check.fix(text, cell);
    if (fixed !== null) text = fixed;
    if (!text) break;
  }
  return text;
}

/** Plans already made: the check runs again after every edit, and a cut is the slowest thing it works out. */
const splitCache = new Map<string, SplitPlan | null>();

/** A row that does not fit into two lines in some language, cut in two (texts after the other fixes). */
function splitRow(p: Prepared, i: number, tracks: readonly Track[], settings: QaSettings, texts: (trackId: string) => string): SplitPlan | null {
  const row = p.live[i];
  const parts: SplitTrack[] = tracks.map((t) => {
    const cell = p.cellAt(t.id, i);
    const text = texts(t.id);
    return { id: t.id, text, line: cell.line, maxLines: cell.maxLines, cps: limitsFor(t.lang, settings).cps, needs: !!text && !fitsLayout(text, cell) };
  });
  const key = JSON.stringify([row.start, row.end, settings.minDuration, parts]);
  if (splitCache.has(key)) return splitCache.get(key)!;
  const plan = planSplit(parts, row.start, row.end, settings.minDuration);
  if (splitCache.size > 5000) splitCache.clear();
  splitCache.set(key, plan);
  return plan;
}

/** Tracks with text in some half of each split row ("r:12" → tracks): an empty half there just continues the line. */
function textInHalves(p: Prepared, tracks: readonly Track[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  p.live.forEach((row, i) => {
    const root = splitRoot(row.key);
    if (root === row.key) return;
    const set = out.get(root) ?? new Set<string>();
    for (const t of tracks) if (p.texts[i].get(t.id)) set.add(t.id);
    out.set(root, set);
  });
  return out;
}

export function checkQuality(input: QaInput): Issue[] {
  const { tracks, settings, glossary = [] } = input;
  const prepared = prepare(input);
  const { live, texts, cellAt } = prepared;
  const issues: Issue[] = [];
  const original = live.map((r) => ({ start: r.start, end: r.end }));
  const needs = readingNeeds(prepared, tracks, settings);
  const halves = textInHalves(prepared, tracks);

  /** Timing that shows the row for `want` seconds (with the neighbours' spare time); undefined when there is no room. */
  const stretch = (i: number, want: number): Fix | undefined => {
    const f = fitRow(i, want, original, original, needs);
    if (!f || f.end - f.start < want - 0.01) return undefined;
    const also: Array<{ rowKey: string; start: number; end: number }> = [];
    if (f.prevEnd !== undefined) also.push({ rowKey: live[i - 1].key, start: live[i - 1].start, end: round(f.prevEnd) });
    if (f.nextStart !== undefined) also.push({ rowKey: live[i + 1].key, start: round(f.nextStart), end: live[i + 1].end });
    return { kind: 'timing', start: round(f.start), end: round(f.end), ...(also.length ? { also } : {}) };
  };

  live.forEach((row, i) => {
    const next = live[i + 1];
    const duration = row.end - row.start;
    const rowTexts = texts[i];
    if (next && row.end > next.start + 0.001) {
      const end = next.start - MIN_GAP;
      issues.push({ kind: 'overlap', rowKey: row.key, info: { s: round(row.end - next.start) }, fix: end - row.start >= 0.3 ? { kind: 'timing', start: row.start, end: round(end) } : undefined });
    }
    if (duration < settings.minDuration - 0.001) {
      issues.push({ kind: 'tooShort', rowKey: row.key, info: { s: round(duration), min: settings.minDuration }, fix: stretch(i, settings.minDuration) });
    }
    const isAd = (text: string, trackId: string) => isRemovableCredit(plainText(text), cellAt(trackId, i).position);
    const spoken = tracks.filter((t) => { const x = rowTexts.get(t.id)!; return x && !isAd(x, t.id); });
    // Lines that fit into no two lines: the row is cut in two (planned once, from the texts after the other fixes).
    let split: SplitPlan | null | undefined;
    const splitFix = (): Fix | undefined => {
      if (split === undefined) split = splitRow(prepared, i, tracks, settings, (id) => fixedText(rowTexts.get(id)!, cellAt(id, i)));
      return split ? { kind: 'split', at: split.at, parts: split.parts } : undefined;
    };
    const continued = halves.get(splitRoot(row.key));
    for (const track of tracks) {
      const text = rowTexts.get(track.id)!;
      const cell = cellAt(track.id, i);
      if (!text) {
        if (spoken.length && !continued?.has(track.id)) issues.push({ kind: 'missing', rowKey: row.key, trackId: track.id });
        continue;
      }
      for (const check of TEXT_CHECKS) {
        const info = check.test(text, cell);
        if (!info) continue;
        const fixed = check.fix(text, cell);
        let fix: Fix | undefined = fixed !== null && fixed !== text ? { kind: 'text', text: fixed } : undefined;
        if (!fix && (check.kind === 'lineLength' || check.kind === 'tooManyLines')) fix = splitFix();
        issues.push({ kind: check.kind, rowKey: row.key, trackId: track.id, info, fix });
        if (check.kind === 'credits' && !fixed) break; // the whole cell is an ad: nothing else to check
      }
      if (isAd(text, track.id)) continue;
      const cps = readingLength(text) / Math.max(duration, 0.001);
      const limit = limitsFor(track.lang, settings).cps;
      if (cps > limit + 0.05) {
        issues.push({ kind: 'cps', rowKey: row.key, trackId: track.id, info: { n: Math.round(cps * 10) / 10, max: Math.round(limit * 10) / 10 }, fix: stretch(i, readingLength(text) / limit) });
      }
      // A dictionary only suggests: the fix is the user's or the model's ("Fix typos with the model").
      const typos = input.typos?.(track.id, text);
      if (typos?.length) issues.push({ kind: 'spelling', rowKey: row.key, trackId: track.id, info: { words: [...new Set(typos)].join(', ') } });
      for (const entry of glossary) {
        const want = entry.terms[track.lang]?.trim();
        if (!want || hasTerm(text, want)) continue;
        const source = spoken.find((t) => t.id !== track.id && t.lang !== track.lang && entry.terms[t.lang]?.trim() && hasTerm(rowTexts.get(t.id)!, entry.terms[t.lang]));
        if (source) issues.push({ kind: 'glossary', rowKey: row.key, trackId: track.id, info: { term: want, source: entry.terms[source.lang] } });
      }
    }
  });
  return issues;
}

/** The fix of one issue as a set to apply (a timing fix may also move its neighbours). */
export function issueFixSet(issue: Issue): FixSet {
  const set: FixSet = { texts: [], timing: [], splits: [] };
  const f = issue.fix;
  if (f?.kind === 'text') set.texts.push({ trackId: issue.trackId!, rowKey: issue.rowKey, text: f.text });
  if (f?.kind === 'timing') set.timing.push({ rowKey: issue.rowKey, start: f.start, end: f.end }, ...(f.also ?? []));
  if (f?.kind === 'split') set.splits.push({ rowKey: issue.rowKey, at: f.at, parts: f.parts });
  return set;
}

export interface FixSet {
  texts: Array<{ trackId: string; rowKey: string; text: string }>;
  timing: Array<{ rowKey: string; start: number; end: number }>;
  /** Rows cut in two (their other fixes are already in the parts; their timing is fixed on the next pass). */
  splits: Array<{ rowKey: string; at: number; parts: Record<string, [string, string]> }>;
}

/**
 * Every automatic fix of the given kinds at once. Several text fixes of one cell are applied one after another
 * (e.g. Arabic letters, then line wrapping), timing fixes of one row are combined. A row cut in two needs one more
 * pass for its halves — the store repeats until nothing is left to fix.
 */
export function fixAll(input: QaInput, kinds: ReadonlySet<IssueKind>, trackIds?: ReadonlySet<string>): FixSet {
  const prepared = prepare(input);
  const { live, texts, cellAt } = prepared;
  const { settings, tracks } = input;
  const result: FixSet = { texts: [], timing: [], splits: [] };
  live.forEach((row, i) => {
    for (const track of tracks) {
      if (trackIds && !trackIds.has(track.id)) continue;
      const original = texts[i].get(track.id)!;
      if (!original) continue;
      const text = fixedText(original, cellAt(track.id, i), kinds);
      if (text !== original) {
        result.texts.push({ trackId: track.id, rowKey: row.key, text });
        // Timing and cuts below are fitted to the corrected text.
        texts[i].set(track.id, text);
      }
    }
  });
  // Lines that fit into no two lines: the row becomes two subtitles.
  const cut = new Set<number>();
  if (kinds.has('lineLength') || kinds.has('tooManyLines')) {
    live.forEach((row, i) => {
      const needs = tracks.some((t) => (!trackIds || trackIds.has(t.id)) && texts[i].get(t.id) && !fitsLayout(texts[i].get(t.id)!, cellAt(t.id, i)));
      const plan = needs ? splitRow(prepared, i, tracks, settings, (id) => texts[i].get(id)!) : null;
      if (!plan) return;
      result.splits.push({ rowKey: row.key, at: plan.at, parts: plan.parts });
      cut.add(i);
    });
  }
  // Timing goes row by row in film order: a row stretched into a pause is already there when the next one looks for room.
  // Two passes: a row that gave time to the one before may itself have got room later.
  if (!kinds.has('overlap') && !kinds.has('tooShort') && !kinds.has('cps')) return result;
  const original = live.map((r) => ({ start: r.start, end: r.end }));
  const times = original.map((t) => ({ ...t }));
  const needs = readingNeeds(prepared, tracks, settings);
  for (const i of cut) needs[i] = Infinity; // a row being cut keeps its time
  const wants = kinds.has('cps') ? readingNeeds(prepared, tracks, { ...settings, minDuration: kinds.has('tooShort') ? settings.minDuration : 0 }, trackIds) : null;
  for (let pass = 0; pass < 2; pass++) {
    live.forEach((_, i) => {
      if (cut.has(i)) return;
      const next = times[i + 1];
      if (pass === 0 && kinds.has('overlap') && next && times[i].end > next.start + 0.001 && next.start - MIN_GAP - times[i].start >= 0.3) times[i].end = next.start - MIN_GAP;
      const want = wants ? wants[i] : settings.minDuration;
      const f = fitRow(i, want, times, original, needs);
      if (!f) return;
      times[i] = { start: f.start, end: f.end };
      if (f.prevEnd !== undefined && !cut.has(i - 1)) times[i - 1].end = f.prevEnd;
      if (f.nextStart !== undefined && !cut.has(i + 1)) times[i + 1].start = f.nextStart;
    });
  }
  live.forEach((row, i) => {
    const t = { start: round(times[i].start), end: round(times[i].end) };
    if (Math.abs(t.start - row.start) > 0.0005 || Math.abs(t.end - row.end) > 0.0005) result.timing.push({ rowKey: row.key, ...t });
  });
  return result;
}
