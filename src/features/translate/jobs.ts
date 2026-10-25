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
import type { ContextLine } from '@core/translate/prompt';
import { buildReviewMessages, CONTINUES, parseReview, type ReviewRow } from '@core/translate/review';
import { translateTasksOffline } from '@features/offlineTranslator/engine';
import { editKey, makeTextOf } from '@features/project/selectors';
import { newId, useProject } from '@features/project/store';
import { translate, useI18n, type MessageKey } from '@shared/i18n';
import { chat, useLlm, usesModelServer } from './providers';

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
const CONTEXT_LINES = 3;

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
  }
  return true;
}

interface RunOptions {
  from: string;
  to: string;
  maxLine: number;
  signal: AbortSignal;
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
  return translateTasks(tasks, (m, s) => chat(llm, m, s ?? o.signal), { ...o, glossary: useProject.getState().glossary, batchSize: llm.batchSize });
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

function contextBefore(rows: readonly GridRow[], index: number, sourceId: string, trackId: string, textOf: (r: GridRow, id: string) => string): ContextLine[] {
  const out: ContextLine[] = [];
  const at = filmPosition(rows);
  for (let i = index - 1; i >= 0 && out.length < CONTEXT_LINES; i--) {
    const source = textOf(rows[i], sourceId);
    if (!spoken(source, at(rows[i].start))) continue;
    out.unshift({ source, target: textOf(rows[i], trackId) || undefined, key: editKey(trackId, rows[i].key) });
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
  const groups = new Map<string, { from: string; to: string; tasks: TranslateTask[] }>();
  for (const c of cells) {
    const from = lang.get(c.sourceId)!, to = lang.get(c.trackId)!;
    const g = groups.get(`${from}>${to}`) ?? { from, to, tasks: [] };
    g.tasks.push({ key: editKey(c.trackId, c.row.key), text: textOf(c.row, c.sourceId), context: contextBefore(rows, c.index, c.sourceId, c.trackId, textOf) });
    groups.set(`${from}>${to}`, g);
  }
  return runJob(t('translate.job.missing'), cells.length, async (signal, progress) => {
    let done = 0, failed = 0;
    for (const g of groups.values()) {
      const apply = (lines: TranslatedLine[]) => useProject.getState().applyTranslations(lines.map((l) => ({ ...splitKey(l.key), text: tidy(l.text, g.to) })));
      const result = await runTasks(g.tasks, {
        from: g.from, to: g.to, maxLine: limitsFor(g.to, s.qa).line, signal,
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
  const task: TranslateTask = { key: editKey(trackId, row.key), text: textOf(row, sourceId), context: contextBefore(rows, index, sourceId, trackId, textOf) };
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

  return runJob(t('review.job'), indexed.length, async (signal, progress) => {
    let fixed = 0, filled = 0, skipped = 0;
    for (let b = 0; b < indexed.length; b += REVIEW_BATCH) {
      signal.throwIfAborted();
      const batch = indexed.slice(b, b + REVIEW_BATCH);
      const first = batch[0].i;
      const context = rows.slice(Math.max(0, first - 2), first).map(toRow);
      const glossary = langs.flatMap((l) => glossaryPairs(useProject.getState().glossary, reference.lang, l.replace(/-\d+$/, ''), batch.map(({ r }) => textOf(r, reference.id))));
      const ask = async (part: typeof batch) => {
        const input = { reference: reference.lang, langs, rows: part.map(({ r }) => toRow(r)), context, glossary, explainIn: useI18n.getState().lang, limits };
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

// ---------------------------------------------------------------- a whole new track

/** Translates a loaded track into another language and adds the result as a new track. */
export function translateTrack(sourceId: string, lang: string): Promise<boolean> {
  const s = useProject.getState();
  const source = s.tracks.find((x) => x.id === sourceId)!;
  const removed = new Set(s.removed[sourceId] ?? []);
  const at = filmPosition(source.cues);
  const cues = source.cues.filter((c) => !removed.has(c.id) && spoken(c.text, at(c.start)));
  const tasks: TranslateTask[] = cues.map((c, i) => ({
    key: String(c.id),
    text: c.text,
    context: cues.slice(Math.max(0, i - CONTEXT_LINES), i).map((x) => ({ source: x.text, key: String(x.id) })),
  }));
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
        from: source.lang, to: lang, maxLine: limitsFor(lang, s.qa).line, signal,
        onBatch: (lines, d) => { for (const l of lines) translated.set(Number(l.key), tidy(l.text, lang)); progress(d); },
      });
      return result.failed.length ? t('translate.doneWithFailed', { n: translated.size, failed: result.failed.length }) : t('translate.trackDone', { n: translated.size });
    } finally {
      // Also after a stop or an error: what is translated becomes a track; "Fill missing" can finish it later.
      await addTrack();
    }
  });
}
