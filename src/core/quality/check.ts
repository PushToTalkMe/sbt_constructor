/**
 * Quality checks on exactly what will be exported: every track on the common grid, with the user's edits.
 * Each issue says what is wrong and, when it can be fixed automatically, how.
 * Timing fixes change the row for all languages at once — the grid is shared.
 */
import type { TextOf } from '../merge/export';
import type { GridRow } from '../merge/grid';
import type { Direction, Track } from '../model/types';
import { isCredit } from '../sync/dialogue';
import { isVisualOrder, mapLines, plainText, readingLength, rewrap, toLogicalOrder, usesVisualOrder, visibleLength } from '../text/layout';
import { fixMixedAlphabets, hasArabicForms, hasMixedAlphabets, toPersianLetters } from '../text/letters';
import { hasTerm, type GlossaryEntry } from '../translate/glossary';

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
  | 'rtlOrder' | 'arabicLetters' | 'mixedAlphabets' | 'tags' | 'spaces' | 'glossary' | 'missing';

export type Severity = 'error' | 'warn' | 'info';

/** Display order, most serious first. */
export const ISSUE_KINDS: readonly IssueKind[] = [
  'credits', 'overlap', 'tooShort', 'cps', 'lineLength', 'tooManyLines', 'rtlOrder', 'arabicLetters', 'mixedAlphabets', 'tags', 'spaces', 'glossary', 'missing',
];

export const SEVERITY: Readonly<Record<IssueKind, Severity>> = {
  credits: 'error', overlap: 'error',
  tooShort: 'warn', cps: 'warn', lineLength: 'warn', tooManyLines: 'warn', rtlOrder: 'warn', arabicLetters: 'warn', mixedAlphabets: 'warn', tags: 'warn',
  spaces: 'info', glossary: 'info', missing: 'info',
};

export type Fix =
  | { kind: 'text'; text: string }
  | { kind: 'timing'; start: number; end: number };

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
}

type Info = Record<string, string | number>;

/** A credit line that goes on in the next one: "Subtitles by" / "زيرنويس از" + the name below. */
const CREDIT_CONTINUES_RE = /(?:\bby|\bот|از|:|-)\s*$/iu;

/** Removes credit lines (and the name line after "…by"), keeping dialogue that shares the cue. */
function removeCredits(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isCredit(plainText(lines[i]))) { out.push(lines[i]); continue; }
    if (CREDIT_CONTINUES_RE.test(plainText(lines[i]))) i++;
  }
  return out.join('\n');
}

/** Drops closing tags that were never opened and closes the ones left open. */
export function balanceTags(text: string): string {
  const open: string[] = [];
  let out = text.replace(/<(\/?)([ibu])>/gi, (tag, close: string, name: string) => {
    const n = name.toLowerCase();
    if (!close) { open.push(n); return tag; }
    const at = open.lastIndexOf(n);
    if (at < 0) return '';
    open.splice(at, 1);
    return tag;
  });
  while (open.length) out += `</${open.pop()}>`;
  return out;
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
  { kind: 'credits', test: (t) => (isCredit(plainText(t)) ? {} : null), fix: removeCredits },
  { kind: 'arabicLetters', test: (t, c) => (c.lang === 'fa' && hasArabicForms(t) ? {} : null), fix: toPersianLetters },
  { kind: 'mixedAlphabets', test: (t) => (hasMixedAlphabets(t) ? {} : null), fix: fixMixedAlphabets },
  { kind: 'tags', test: (t) => (balanceTags(t) !== t ? {} : null), fix: (t) => balanceTags(t) },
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
  cells: Map<string, Cell>;
}

function prepare({ rows, tracks, textOf, settings }: QaInput): Prepared {
  const live: GridRow[] = [];
  const texts: Map<string, string>[] = [];
  for (const row of rows) {
    const m = new Map(tracks.map((t) => [t.id, textOf(row, t.id).trim()]));
    if ([...m.values()].some(Boolean)) { live.push(row); texts.push(m); }
  }
  const cells = new Map(tracks.map((t): [string, Cell] => {
    const lines = t.dir === 'rtl' ? texts.flatMap((m) => (m.get(t.id) ?? '').split('\n')) : [];
    return [t.id, { lang: t.lang, dir: t.dir, line: limitsFor(t.lang, settings).line, maxLines: settings.maxLines, visual: usesVisualOrder(lines) }];
  }));
  return { live, texts, cells };
}

export function checkQuality(input: QaInput): Issue[] {
  const { tracks, settings, glossary = [] } = input;
  const { live, texts, cells } = prepare(input);
  const issues: Issue[] = [];

  /** Timing that shows the row for `needed` seconds without touching its neighbours; undefined when there is no room. */
  const stretch = (i: number, needed: number): Fix | undefined => {
    const row = live[i], prev = live[i - 1], next = live[i + 1];
    const latestEnd = next ? Math.max(row.end, next.start - MIN_GAP) : row.start + needed;
    const end = Math.min(latestEnd, row.start + needed);
    let start = row.start;
    if (end - start < needed) start = Math.max(prev ? Math.min(row.start, prev.end + MIN_GAP) : 0, end - needed);
    if (end - start < needed - 0.01) return undefined;
    return { kind: 'timing', start: round(start), end: round(end) };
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
    const spoken = tracks.filter((t) => { const x = rowTexts.get(t.id)!; return x && !isCredit(plainText(x)); });
    for (const track of tracks) {
      const text = rowTexts.get(track.id)!;
      const cell = cells.get(track.id)!;
      if (!text) {
        if (spoken.length) issues.push({ kind: 'missing', rowKey: row.key, trackId: track.id });
        continue;
      }
      for (const check of TEXT_CHECKS) {
        const info = check.test(text, cell);
        if (!info) continue;
        const fixed = check.fix(text, cell);
        issues.push({ kind: check.kind, rowKey: row.key, trackId: track.id, info, fix: fixed !== null && fixed !== text ? { kind: 'text', text: fixed } : undefined });
        if (check.kind === 'credits' && !fixed) break; // the whole cell is an ad: nothing else to check
      }
      if (isCredit(plainText(text))) continue;
      const cps = readingLength(text) / Math.max(duration, 0.001);
      const limit = limitsFor(track.lang, settings).cps;
      if (cps > limit + 0.05) {
        issues.push({ kind: 'cps', rowKey: row.key, trackId: track.id, info: { n: Math.round(cps * 10) / 10, max: Math.round(limit * 10) / 10 }, fix: stretch(i, readingLength(text) / limit) });
      }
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

export interface FixSet {
  texts: Array<{ trackId: string; rowKey: string; text: string }>;
  timing: Array<{ rowKey: string; start: number; end: number }>;
}

/**
 * Every automatic fix of the given kinds at once. Several text fixes of one cell are applied one after another
 * (e.g. Arabic letters, then line wrapping), timing fixes of one row are combined.
 */
export function fixAll(input: QaInput, kinds: ReadonlySet<IssueKind>, trackIds?: ReadonlySet<string>): FixSet {
  const { live, texts, cells } = prepare(input);
  const result: FixSet = { texts: [], timing: [] };
  live.forEach((row, i) => {
    for (const track of input.tracks) {
      if (trackIds && !trackIds.has(track.id)) continue;
      const original = texts[i].get(track.id)!;
      if (!original) continue;
      let text = original;
      const cell = cells.get(track.id)!;
      for (const check of TEXT_CHECKS) {
        if (!kinds.has(check.kind) || !check.test(text, cell)) continue;
        const fixed = check.fix(text, cell);
        if (fixed !== null) text = fixed;
        if (!text) break;
      }
      if (text !== original) result.texts.push({ trackId: track.id, rowKey: row.key, text });
    }
  });
  // Timing goes row by row in film order: a row stretched into a pause is already there when the next one looks for room.
  const { settings, tracks } = input;
  if (!kinds.has('overlap') && !kinds.has('tooShort') && !kinds.has('cps')) return result;
  const times = live.map((r) => ({ start: r.start, end: r.end }));
  live.forEach((row, i) => {
    const prev = times[i - 1], next = live[i + 1];
    let { start, end } = times[i];
    if (kinds.has('overlap') && next && end > next.start + 0.001 && next.start - MIN_GAP - start >= 0.3) end = next.start - MIN_GAP;
    let needed = kinds.has('tooShort') ? settings.minDuration : 0;
    if (kinds.has('cps')) {
      for (const track of tracks) {
        if (trackIds && !trackIds.has(track.id)) continue;
        const text = texts[i].get(track.id)!;
        if (text && !isCredit(plainText(text))) needed = Math.max(needed, readingLength(text) / limitsFor(track.lang, settings).cps);
      }
    }
    if (end - start < needed - 0.001) {
      const e = Math.min(next ? Math.max(end, next.start - MIN_GAP) : start + needed, start + needed);
      const s = e - start < needed ? Math.max(prev ? Math.min(start, prev.end + MIN_GAP) : 0, e - needed) : start;
      if (e - s >= needed - 0.01) { start = s; end = e; }
    }
    times[i] = { start: round(start), end: round(end) };
    if (Math.abs(times[i].start - row.start) > 0.0005 || Math.abs(times[i].end - row.end) > 0.0005) result.timing.push({ rowKey: row.key, ...times[i] });
  });
  return result;
}
