/**
 * Translation jobs started from the screens: fill missing lines, translate a whole track, translate one cell.
 * One job runs at a time; its progress lives in `useJob`. Results are written into the project as they come,
 * so a cancelled or failed job keeps what was already translated.
 */
import { create } from 'zustand';
import { isRtlLanguage } from '@core/encoding';
import { splitRoot, withTiming, type GridRow } from '@core/merge/grid';
import type { Cue, Track } from '@core/model/types';
import { limitsFor } from '@core/quality/check';
import { isRemovableCredit } from '@core/sync/dialogue';
import { plainText, readingLength } from '@core/text/layout';
import { toPersianLetters } from '@core/text/letters';
import { translateTasks, type BatchResult, type TranslatedLine, type TranslateTask } from '@core/translate/batch';
import { glossaryPairs } from '@core/translate/glossary';
import { buildNotesMessages, estimateTokens, filmText, notesFromAnswer, type ContextLine } from '@core/translate/prompt';
import { buildProofMessages, parseProof, type ProofLine } from '@core/translate/proofread';
import { buildReviewMessages, CONTINUES, parseReview, type ReviewRow } from '@core/translate/review';
import { spellCheckNow } from '@features/spelling/store';
import { translateTasksOffline } from '@features/offlineTranslator/engine';
import { editKey, makeTextOf } from '@features/project/selectors';
import { newId, useProject } from '@features/project/store';
import { translate, useI18n, type MessageKey } from '@shared/i18n';
import { chat, CONTEXT_WINDOW, filmContextSize, setContextSize, useLlm, usesModelServer } from './providers';

interface JobState {
  running: boolean;
  title: string;
  done: number;
  total: number;
  controller: AbortController | null;
}

export const useJob = create<JobState>(() => ({ running: false, title: '', done: 0, total: 0, controller: null }));

export const cancelJob = () => useJob.getState().controller?.abort();

const t = (key: MessageKey, params?: Record<string, string | number>) => translate(useI18n.getState().lang, key, params);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Lines before and after the ones being translated, as chosen on the "Translate" screen. */
const contextWindow = () => CONTEXT_WINDOW[useLlm.getState().context];
/** The whole film goes into the requests only in that mode, and only to a model server. */
const wholeFilm = () => { const llm = useLlm.getState(); return llm.kind !== 'builtin' && llm.context === 'film'; };
/** The film notes, when there are any. */
const filmNotes = () => useProject.getState().filmNotes.trim() || undefined;

/**
 * Gives the model enough context for these texts for the rest of the job (it is set back when the job ends):
 * the film itself plus the notes and room for the requests.
 */
function reserveContext(film: string | undefined) {
  if (!film) return;
  setContextSize(filmContextSize(estimateTokens(film) + estimateTokens(filmNotes() ?? '')));
}

/** Model output tidied for the target language. */
const tidy = (text: string, lang: string) => (lang === 'fa' ? toPersianLetters(text) : text);
/** A line worth translating: not empty and not a translator's ad (`position` 0…1 through the film). */
const spoken = (text: string, position: number) => !!text.trim() && !isRemovableCredit(plainText(text), position);
/** Time → position 0…1 through the film these rows or cues cover. */
function filmPosition(items: ReadonlyArray<{ start: number; end: number }>): (time: number) => number {
  const first = items[0]?.start ?? 0;
  const span = Math.max(1, (items[items.length - 1]?.end ?? 0) - first);
  return (time) => (time - first) / span;
}

/**
 * Runs a job; returns false when another one is running or no model is chosen.
 * `history` makes the whole job one undo step.
 */
async function runJob(
  title: string,
  total: number,
  work: (signal: AbortSignal, progress: (done: number) => void) => Promise<string>,
  history?: MessageKey,
): Promise<boolean> {
  const project = useProject.getState();
  if (useJob.getState().running) return false;
  const llm = useLlm.getState();
  if (llm.kind !== 'builtin' && !usesModelServer(llm)) { project.notify(t('translate.needModel')); return false; }
  if (history) project.remember(history);
  const controller = new AbortController();
  useJob.setState({ running: true, title, done: 0, total, controller });
  try {
    project.showToast(await work(controller.signal, (done) => useJob.setState({ done })));
  } catch (error) {
    if (controller.signal.aborted) project.showToast(t('translate.stopped', { n: useJob.getState().done }));
    else project.notify(t('translate.error', { error: errorText(error) }));
  } finally {
    useJob.setState({ running: false, controller: null });
    setContextSize(null);
  }
  return true;
}

interface RunOptions {
  from: string;
  to: string;
  maxLine: number;
  signal: AbortSignal;
  /** The whole film in the source language (filmText) — sent only in the whole-film mode. */
  film?: string;
  onBatch?: (lines: TranslatedLine[], done: number, total: number) => void;
}

/**
 * Translates with the engine chosen on the "Translate" screen: the built-in offline translator (downloads its models
 * first when needed, shown in the progress bar) or a model server with the glossary.
 */
function runTasks(tasks: readonly TranslateTask[], o: RunOptions): Promise<BatchResult> {
  const llm = useLlm.getState();
  if (llm.kind === 'builtin') {
    const { title, total } = useJob.getState();
    return translateTasksOffline(tasks, {
      ...o,
      onDownload: (share) => useJob.setState(share < 1
        ? { title: t('translate.job.models'), done: Math.round(share * 100), total: 100 }
        : { title, total, done: 0 }),
    });
  }
  const film = wholeFilm() ? o.film : undefined;
  reserveContext(film);
  return translateTasks(tasks, (m, s) => chat(llm, m, s ?? o.signal), {
    ...o, film, notes: filmNotes(), glossary: useProject.getState().glossary, batchSize: llm.batchSize,
  });
}

/** All spoken lines of a track in film order, as one block for the model. */
function filmOf(rows: readonly GridRow[], trackId: string, textOf: (r: GridRow, id: string) => string): string {
  const at = filmPosition(rows);
  return filmText(rows.map((r) => textOf(r, trackId)).filter((text, i) => spoken(text, at(rows[i].start))));
}

// ---------------------------------------------------------------- missing lines

export interface MissingCell {
  row: GridRow;
  index: number;
  trackId: string;
  sourceId: string;
}

/** Row cut in two ("r:12") → tracks with text in one of its halves: an empty other half just continues that line. */
function textInHalves(rows: readonly GridRow[], tracks: readonly Track[], textOf: (r: GridRow, id: string) => string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const row of rows) {
    const root = splitRoot(row.key);
    if (root === row.key) continue;
    const set = out.get(root) ?? new Set<string>();
    for (const t of tracks) if (textOf(row, t.id).trim()) set.add(t.id);
    out.set(root, set);
  }
  return out;
}

/**
 * Rows where a track has no text while another language has a spoken line.
 * The source is the first track in `sourceOrder` with text there.
 */
export function planMissing(rows: readonly GridRow[], tracks: readonly Track[], textOf: (r: GridRow, id: string) => string, targetIds: ReadonlySet<string>, sourceOrder: readonly string[]): MissingCell[] {
  const lang = new Map(tracks.map((x) => [x.id, x.lang]));
  const out: MissingCell[] = [];
  const at = filmPosition(rows);
  const continued = textInHalves(rows, tracks, textOf);
  rows.forEach((row, index) => {
    for (const trackId of targetIds) {
      if (textOf(row, trackId).trim() || continued.get(splitRoot(row.key))?.has(trackId)) continue;
      const sourceId = sourceOrder.find((id) => id !== trackId && lang.get(id) !== lang.get(trackId) && spoken(textOf(row, id), at(row.start)));
      if (sourceId) out.push({ row, index, trackId, sourceId });
    }
  });
  return out;
}

/** Spoken source lines just before a row, with their translation where there is one (the window's "before"). */
function contextBefore(rows: readonly GridRow[], index: number, sourceId: string, trackId: string, textOf: (r: GridRow, id: string) => string): ContextLine[] {
  const out: ContextLine[] = [];
  const at = filmPosition(rows);
  const count = contextWindow().before;
  for (let i = index - 1; i >= 0 && out.length < count; i--) {
    const source = textOf(rows[i], sourceId);
    if (!spoken(source, at(rows[i].start))) continue;
    out.unshift({ source, target: textOf(rows[i], trackId) || undefined, key: editKey(trackId, rows[i].key) });
  }
  return out;
}

/** Spoken source lines right after a row (the window's "after"): what comes next often decides the meaning. */
function contextAfter(rows: readonly GridRow[], index: number, sourceId: string, textOf: (r: GridRow, id: string) => string): string[] {
  const out: string[] = [];
  const at = filmPosition(rows);
  const count = contextWindow().after;
  for (let i = index + 1; i < rows.length && out.length < count; i++) {
    const source = textOf(rows[i], sourceId);
    if (spoken(source, at(rows[i].start))) out.push(source);
  }
  return out;
}

/** Current rows and texts of the project (with timing and text edits). */
function projectView() {
  const s = useProject.getState();
  return { s, rows: withTiming(s.run?.grid ?? [], s.timing), textOf: makeTextOf(s.referenceId, s.edits) };
}

const splitKey = (key: string) => { const at = key.indexOf('|'); return { trackId: key.slice(0, at), rowKey: key.slice(at + 1) }; };

/** Every track, the reference first as the source: what "Fix everything" fills. */
function allTracksPlan() {
  const { s, rows, textOf } = projectView();
  const order = [...(s.referenceId ? [s.referenceId] : []), ...s.tracks.map((x) => x.id).filter((id) => id !== s.referenceId)];
  return { targets: new Set(s.tracks.map((x) => x.id)), order, count: planMissing(rows, s.tracks, textOf, new Set(s.tracks.map((x) => x.id)), order).length };
}

/** Lines missing in some language while another one has a spoken line (all tracks). */
export const missingCount = () => allTracksPlan().count;

/** Fills every missing line of every track (the reference is the first source). */
export function translateAllMissing(): Promise<boolean> {
  const { targets, order } = allTracksPlan();
  return translateMissing(targets, order);
}

export function translateMissing(targetIds: ReadonlySet<string>, sourceOrder: readonly string[]): Promise<boolean> {
  const { s, rows, textOf } = projectView();
  const cells = planMissing(rows, s.tracks, textOf, targetIds, sourceOrder);
  if (!cells.length) { s.showToast(t('translate.nothingMissing')); return Promise.resolve(false); }
  const lang = new Map(s.tracks.map((x) => [x.id, x.lang]));
  // One request group per language pair, rows in film order.
  const groups = new Map<string, { from: string; to: string; sourceId: string; tasks: TranslateTask[] }>();
  for (const c of cells) {
    const from = lang.get(c.sourceId)!, to = lang.get(c.trackId)!;
    const g = groups.get(`${from}>${to}`) ?? { from, to, sourceId: c.sourceId, tasks: [] };
    g.tasks.push({
      key: editKey(c.trackId, c.row.key), text: textOf(c.row, c.sourceId),
      context: contextBefore(rows, c.index, c.sourceId, c.trackId, textOf), after: contextAfter(rows, c.index, c.sourceId, textOf),
    });
    groups.set(`${from}>${to}`, g);
  }
  return runJob(t('translate.job.missing'), cells.length, async (signal, progress) => {
    let done = 0, failed = 0;
    for (const g of groups.values()) {
      const apply = (lines: TranslatedLine[]) => useProject.getState().applyTranslations(lines.map((l) => ({ ...splitKey(l.key), text: tidy(l.text, g.to) })));
      // The whole film in the source language: the reference when it is in that language.
      const filmTrack = lang.get(s.referenceId ?? '') === g.from ? s.referenceId! : g.sourceId;
      const result = await runTasks(g.tasks, {
        from: g.from, to: g.to, maxLine: limitsFor(g.to, s.qa).line, signal, film: wholeFilm() ? filmOf(rows, filmTrack, textOf) : undefined,
        onBatch: (lines, d) => { apply(lines); progress(done + d); },
      });
      done += g.tasks.length;
      failed += result.failed.length;
    }
    return failed ? t('translate.doneWithFailed', { n: done - failed, failed }) : t('translate.done', { n: done });
  }, 'history.translate');
}

/** Translates the text of one row into `trackId`'s language (context menu "Translate with the model"). */
export function translateCell(row: GridRow, trackId: string): Promise<boolean> {
  const { s, rows, textOf } = projectView();
  const order = [s.referenceId!, ...s.tracks.map((x) => x.id).filter((id) => id !== s.referenceId)];
  const target = s.tracks.find((x) => x.id === trackId)!;
  const position = filmPosition(rows)(row.start);
  const sourceId = order.find((id) => id !== trackId && s.tracks.find((x) => x.id === id)?.lang !== target.lang && spoken(textOf(row, id), position));
  if (!sourceId) { s.showToast(t('translate.noSource')); return Promise.resolve(false); }
  const from = s.tracks.find((x) => x.id === sourceId)!.lang;
  const index = rows.findIndex((r) => r.key === row.key);
  // One line from the menu is answered quickly: the window around it and the notes, not the whole film.
  const task: TranslateTask = {
    key: editKey(trackId, row.key), text: textOf(row, sourceId),
    context: contextBefore(rows, index, sourceId, trackId, textOf), after: contextAfter(rows, index, sourceId, textOf),
  };
  return runJob(t('translate.job.cell'), 1, async (signal) => {
    const result = await runTasks([task], { from, to: target.lang, maxLine: limitsFor(target.lang, s.qa).line, signal });
    if (!result.lines.length) throw new Error(t('translate.noAnswer'));
    useProject.getState().applyTranslations([{ trackId, rowKey: row.key, text: tidy(result.lines[0].text, target.lang) }]);
    return t('translate.done', { n: 1 });
  }, 'history.translate');
}

// ---------------------------------------------------------------- meaning check

const REVIEW_BATCH = 10;

/** Rows the meaning check looks at: the reference has a spoken line and another language exists. */
export function reviewableRows(): number {
  const { s, rows, textOf } = projectView();
  const at = filmPosition(rows);
  return s.referenceId ? rows.filter((r) => spoken(textOf(r, s.referenceId!), at(r.start))).length : 0;
}

/**
 * The local model checks every row with all its languages against the reference, in context, and corrects wrong or
 * missing lines right away (marked ✨ with the reason). One undo step for the whole check.
 */
export function reviewMeaning(): Promise<boolean> {
  const { s, rows, textOf } = projectView();
  const reference = s.tracks.find((x) => x.id === s.referenceId);
  if (!reference) return Promise.resolve(false);
  const others = s.tracks.filter((x) => x.id !== reference.id);
  // Languages as row keys; a second track in the same language gets "-2".
  const keyOf = new Map<string, string>();
  for (const tr of others) {
    let k = tr.lang, i = 2;
    while ([...keyOf.values()].includes(k) || k === reference.lang) k = `${tr.lang}-${i++}`;
    keyOf.set(tr.id, k);
  }
  keyOf.set(reference.id, reference.lang);
  const trackOf = new Map([...keyOf].map(([id, k]) => [k, id]));
  const langs = others.map((tr) => keyOf.get(tr.id)!);
  const continued = textInHalves(rows, s.tracks, textOf);
  const at = filmPosition(rows);
  /** A row as the model sees it: every language, "↑" where a cut line goes on, and lines too long to read in time. */
  const toRow = (r: GridRow): ReviewRow => {
    const texts: Record<string, string> = {}, shorten: Record<string, number> = {};
    for (const tr of [reference, ...others]) {
      const k = keyOf.get(tr.id)!, text = textOf(r, tr.id);
      texts[k] = !text.trim() && continued.get(splitRoot(r.key))?.has(tr.id) ? CONTINUES : text;
      const budget = Math.floor((r.end - r.start) * limitsFor(tr.lang, s.qa).cps);
      if (spoken(text, at(r.start)) && readingLength(text) > budget + 1) shorten[k] = Math.max(8, budget);
    }
    return { key: r.key, texts, ...(Object.keys(shorten).length ? { shorten } : {}) };
  };
  const limits = { line: Object.fromEntries([reference, ...others].map((tr) => [keyOf.get(tr.id)!, limitsFor(tr.lang, s.qa).line])), lines: s.qa.maxLines };
  // Rows with a reference line; rows without one only when a line there has to be shortened.
  const indexed = rows.map((r, i) => ({ r, i })).filter(({ r }) => spoken(textOf(r, reference.id), at(r.start)) || !!toRow(r).shorten);
  if (!indexed.length || !others.length) { s.showToast(t('review.nothing')); return Promise.resolve(false); }
  const llm = useLlm.getState();
  if (llm.kind === 'builtin' || !usesModelServer(llm)) { s.notify(t('review.needModel')); return Promise.resolve(false); }

  // Rows carry every language, so the window is narrower than for translation: 10 rows before and 3 after.
  const { before, after } = llm.context === 'short' ? { before: 2, after: 0 } : { before: 10, after: 3 };
  const film = wholeFilm() ? filmOf(rows, reference.id, textOf) : undefined;
  const notes = filmNotes();

  return runJob(t('review.job'), indexed.length, async (signal, progress) => {
    reserveContext(film);
    let fixed = 0, filled = 0, skipped = 0;
    for (let b = 0; b < indexed.length; b += REVIEW_BATCH) {
      signal.throwIfAborted();
      const batch = indexed.slice(b, b + REVIEW_BATCH);
      const first = batch[0].i, last = batch[batch.length - 1].i;
      const context = rows.slice(Math.max(0, first - before), first).map(toRow);
      const following = rows.slice(last + 1, last + 1 + after).map(toRow);
      const glossary = langs.flatMap((l) => glossaryPairs(useProject.getState().glossary, reference.lang, l.replace(/-\d+$/, ''), batch.map(({ r }) => textOf(r, reference.id))));
      const ask = async (part: typeof batch) => {
        const input = {
          reference: reference.lang, langs, rows: part.map(({ r }) => toRow(r)), context, after: following, glossary,
          explainIn: useI18n.getState().lang, limits, notes, film,
        };
        return parseReview(await chat(llm, buildReviewMessages(input), signal, true), input);
      };
      // A batch the model could not answer in JSON is split once; what still fails is left unchecked.
      let verdicts = await ask(batch);
      if (!verdicts && batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        const [a, c] = [await ask(batch.slice(0, half)), await ask(batch.slice(half))];
        verdicts = [...(a ?? []), ...(c ?? [])];
        if (!a) skipped += half;
        if (!c) skipped += batch.length - half;
      } else if (!verdicts) skipped += batch.length;
      const changes = (verdicts ?? []).map((v) => {
        const trackId = trackOf.get(v.lang)!;
        const row = batch.find(({ r }) => r.key === v.key)!.r;
        if (textOf(row, trackId).trim()) fixed++; else filled++;
        const lang = s.tracks.find((x) => x.id === trackId)!.lang;
        return { trackId, rowKey: v.key, text: tidy(v.fix, lang), note: v.why || t('review.noteDefault') };
      });
      useProject.getState().applyTranslations(changes);
      progress(Math.min(b + REVIEW_BATCH, indexed.length));
    }
    return t('review.done', { n: indexed.length - skipped, fixed, filled }) + (skipped ? ` ${t('review.skipped', { n: skipped })}` : '');
  }, 'history.review');
}

// ---------------------------------------------------------------- proofreading

const PROOF_BATCH = 25;

/**
 * Lines to proofread: spoken lines of every track (the reference too), with the words its dictionary does not know;
 * only the lines with such words when `onlySuspects`.
 */
function proofPlan(onlySuspects: boolean) {
  const { s, rows, textOf } = projectView();
  const spell = spellCheckNow();
  const at = filmPosition(rows);
  const plan = s.tracks.map((track) => {
    const lines: ProofLine[] = [];
    for (const r of rows) {
      const text = textOf(r, track.id);
      if (!spoken(text, at(r.start))) continue;
      const suspects = spell?.words(track.id, text) ?? [];
      if (onlySuspects && !suspects.length) continue;
      lines.push({ key: r.key, text, ...(suspects.length ? { suspects: [...new Set(suspects)] } : {}) });
    }
    return { track, lines };
  }).filter((p) => p.lines.length);
  return { s, plan, count: plan.reduce((n, p) => n + p.lines.length, 0) };
}

/** How many lines proofreading would send. */
export const proofCount = (onlySuspects: boolean) => proofPlan(onlySuspects).count;

/**
 * The local model corrects spelling, typos, grammar and punctuation in every language, the reference included.
 * Only corrections are taken (a rewritten line is skipped); changed lines are marked ✨ with the reason. One undo step.
 */
export function proofread(onlySuspects = false): Promise<boolean> {
  const { s, plan, count } = proofPlan(onlySuspects);
  if (!count) { s.showToast(t(onlySuspects ? 'proof.noSuspects' : 'proof.nothing')); return Promise.resolve(false); }
  const llm = useLlm.getState();
  if (llm.kind === 'builtin' || !usesModelServer(llm)) { s.notify(t('proof.needModel')); return Promise.resolve(false); }
  return runJob(t('proof.job'), count, async (signal, progress) => {
    let done = 0, fixed = 0, rejected = 0, skipped = 0;
    for (const { track, lines } of plan) {
      const names = [...new Set(useProject.getState().glossary.map((e) => e.terms[track.lang]?.trim()).filter((x): x is string => !!x))].slice(0, 80);
      const maxLine = limitsFor(track.lang, s.qa).line;
      for (let b = 0; b < lines.length; b += PROOF_BATCH) {
        signal.throwIfAborted();
        const batch = lines.slice(b, b + PROOF_BATCH);
        const ask = async (part: ProofLine[]) => parseProof(
          await chat(llm, buildProofMessages({ lang: track.lang, lines: part, names, explainIn: useI18n.getState().lang }), signal, true),
          { lines: part }, maxLine,
        );
        // An answer that is not JSON: the batch is split once, what still fails stays unchecked.
        let result = await ask(batch);
        if (!result && batch.length > 1) {
          const half = Math.ceil(batch.length / 2);
          const [a, c] = [await ask(batch.slice(0, half)), await ask(batch.slice(half))];
          if (!a) skipped += half;
          if (!c) skipped += batch.length - half;
          result = { fixes: [...(a?.fixes ?? []), ...(c?.fixes ?? [])], rejected: (a?.rejected ?? 0) + (c?.rejected ?? 0) };
        } else if (!result) skipped += batch.length;
        if (result) {
          rejected += result.rejected;
          fixed += result.fixes.length;
          useProject.getState().applyTranslations(result.fixes.map((f) => ({ trackId: track.id, rowKey: f.key, text: tidy(f.fix, track.lang), note: f.why || t('proof.noteDefault') })));
        }
        done += batch.length;
        progress(done);
      }
    }
    return t('proof.done', { n: count - skipped, fixed }) + (rejected ? ` ${t('proof.rejected', { n: rejected })}` : '') + (skipped ? ` ${t('review.skipped', { n: skipped })}` : '');
  }, 'history.proofread');
}

/**
 * The whole film as context for the current project: its size in tokens (reference track) and the context the model
 * needs for it. Zero tokens before the tracks are aligned.
 */
export function filmContext(): { tokens: number; size: number } {
  const { s, rows, textOf } = projectView();
  if (!s.referenceId || !rows.length) return { tokens: 0, size: 0 };
  const tokens = estimateTokens(filmOf(rows, s.referenceId, textOf)) + estimateTokens(s.filmNotes);
  return { tokens, size: filmContextSize(tokens) };
}

// ---------------------------------------------------------------- film notes

/** Lines per request when the model reads the film for its notes: with the notes they fit an ordinary context. */
const NOTES_PART = 220;

/** How many requests the notes take for the current project (0 — nothing to read). */
export function notesParts(): number {
  const { s, rows, textOf } = projectView();
  if (!s.referenceId) return 0;
  return Math.ceil(filmOf(rows, s.referenceId, textOf).split('\n').filter(Boolean).length / NOTES_PART);
}

/**
 * The model reads the reference track part by part and keeps short notes about the film: characters and their sex,
 * who speaks to whom informally or formally, the setting, recurring terms, tone. Each part updates the notes;
 * they replace the notes in the project at the end (a stopped run keeps what it has written).
 */
export function makeFilmNotes(): Promise<boolean> {
  const { s, rows, textOf } = projectView();
  const reference = s.tracks.find((x) => x.id === s.referenceId);
  const llm = useLlm.getState();
  if (!reference) return Promise.resolve(false);
  if (llm.kind === 'builtin' || !usesModelServer(llm)) { s.notify(t('notes.needModel')); return Promise.resolve(false); }
  const lines = filmOf(rows, reference.id, textOf).split('\n').filter(Boolean);
  const parts = Math.ceil(lines.length / NOTES_PART);
  if (!parts) { s.showToast(t('notes.nothing')); return Promise.resolve(false); }
  return runJob(t('notes.job'), parts, async (signal, progress) => {
    let notes = '';
    try {
      for (let p = 0; p < parts; p++) {
        signal.throwIfAborted();
        const part = lines.slice(p * NOTES_PART, (p + 1) * NOTES_PART);
        const answer = notesFromAnswer(await chat(llm, buildNotesMessages({
          lang: reference.lang, notes, lines: part, from: p * NOTES_PART, total: lines.length, inLang: useI18n.getState().lang,
        }), signal));
        // A part the model answered with nothing keeps the notes so far.
        if (answer) notes = answer;
        progress(p + 1);
      }
      return t('notes.done');
    } finally {
      if (notes) useProject.getState().setFilmNotes(notes);
    }
  });
}

// ---------------------------------------------------------------- a whole new track

/** Translates a loaded track into another language and adds the result as a new track. */
export function translateTrack(sourceId: string, lang: string): Promise<boolean> {
  const s = useProject.getState();
  const source = s.tracks.find((x) => x.id === sourceId)!;
  const removed = new Set(s.removed[sourceId] ?? []);
  const at = filmPosition(source.cues);
  const cues = source.cues.filter((c) => !removed.has(c.id) && spoken(c.text, at(c.start)));
  const { before, after } = contextWindow();
  const tasks: TranslateTask[] = cues.map((c, i) => ({
    key: String(c.id),
    text: c.text,
    context: cues.slice(Math.max(0, i - before), i).map((x) => ({ source: x.text, key: String(x.id) })),
    after: cues.slice(i + 1, i + 1 + after).map((x) => x.text),
  }));
  const film = wholeFilm() ? filmText(cues.map((c) => c.text)) : undefined;
  const translated = new Map<number, string>();
  const llm = useLlm.getState();
  const model = llm.kind === 'builtin' ? 'SubConstructor' : llm.model || llm.kind;

  const addTrack = async () => {
    if (!translated.size) return;
    const out: Cue[] = cues.filter((c) => translated.has(c.id)).map((c) => ({ ...c, text: translated.get(c.id)! }));
    const base = s.baseName || source.fileName.replace(/\.[^.]+$/, '');
    await useProject.getState().addTranslatedTrack({
      id: newId(), fileName: `${base}.${lang.split('-')[0].toUpperCase()} (${model}).srt`, format: 'srt',
      lang, dir: isRtlLanguage(lang) ? 'rtl' : 'ltr', encoding: 'utf-8', encodingConfidence: 1, cues: out,
      origin: { kind: 'translation', from: sourceId, model },
    });
  };

  return runJob(t('translate.job.track', { lang }), tasks.length, async (signal, progress) => {
    try {
      const result = await runTasks(tasks, {
        from: source.lang, to: lang, maxLine: limitsFor(lang, s.qa).line, signal, film,
        onBatch: (lines, d) => { for (const l of lines) translated.set(Number(l.key), tidy(l.text, lang)); progress(d); },
      });
      return result.failed.length ? t('translate.doneWithFailed', { n: translated.size, failed: result.failed.length }) : t('translate.trackDone', { n: translated.size });
    } finally {
      // Also after a stop or an error: what is translated becomes a track; "Fill missing" can finish it later.
      await addTrack();
    }
  });
}
