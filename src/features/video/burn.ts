/**
 * "Video with burned-in subtitles": the film chosen on the disk, the options, the expected size, the FFmpeg job and
 * its result. The subtitles are taken as they are when the job starts (later edits do not change a running job).
 */
import { create } from 'zustand';
import {
  AUDIO_RATES, burnPasses, copiesPicture, DEFAULT_COMPRESSION, estimateSize, outputFps, outputName, RF_MAX, RF_MIN,
  sampledRate, samplePlan, SUBTITLE_FILE, type BurnPlan, type Compression, type JobProgress, type VideoEncoder,
} from '@core/video/burn';
import { defaultAudio, type FilmInfo } from '@core/video/probe';
import { toAss, type MergedLook, type TextOf } from '@core/merge/export';
import { withTiming } from '@core/merge/grid';
import { embedRtl, isVisualOrder, mapLines, toLogicalOrder, usesVisualOrder } from '@core/text/layout';
import { makeTextOf } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { useWatch } from '@features/watch/store';
import { cancelJob, fileSize, freeSpace, pickFilmPath, pickOutputPath, probeFilm, runJob, sampleSizes } from '@platform/videoTools';
import { rememberFilmPath } from './filmPath';
import { checkVideoTools, useVideoTools } from './tools';

/** 'all' — every language as in the merged file; 'none' — only the MP4, no subtitles; else one track id. */
export type BurnSubs = string;

type Phase = 'idle' | 'probing' | 'ready' | 'running' | 'done' | 'error';

export interface BurnResult {
  output: string;
  size: number;
  seconds: number;
}

/** The new file's size measured on encoded pieces of the film, for one set of settings. */
export interface SizeMeasure {
  /** The settings it is for (see measureKey). */
  key: string;
  phase: 'measuring' | 'done' | 'failed';
  done: number;
  total: number;
  /** Bits per second of the picture. */
  rate?: number;
}

interface BurnState {
  phase: Phase;
  path: string | null;
  film: FilmInfo | null;
  subs: BurnSubs;
  /** Sound tracks kept, the main one first. */
  audio: number[];
  compression: Compression;
  encoder: VideoEncoder | null;
  /** Text size, 1 — usual (taken from the "Просмотр" tab). */
  size: number;
  measure: SizeMeasure | null;
  progress: JobProgress | null;
  startedAt: number;
  output: string | null;
  result: BurnResult | null;
  /** 'probe', 'noVideo', 'same', 'cancelled' or FFmpeg's own words. */
  error: string | null;
  set(patch: Partial<Pick<BurnState, 'subs' | 'audio' | 'encoder' | 'size'>>): void;
}

// ---------------------------------------------------------------- remembered compression settings

const SETTINGS_KEY = 'subconstructor.burnCompression';

function loadCompression(): Compression {
  const c = { ...DEFAULT_COMPRESSION };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<Compression> | null;
    if (!saved) return c;
    if (saved.codec === 'h264' || saved.codec === 'h265') c.codec = saved.codec;
    if (typeof saved.rf === 'number' && saved.rf >= RF_MIN && saved.rf <= RF_MAX) c.rf = Math.round(saved.rf);
    if (saved.speed === 'fast' || saved.speed === 'medium' || saved.speed === 'slow') c.speed = saved.speed;
    if ((AUDIO_RATES as readonly number[]).includes(saved.audioRate ?? 0)) c.audioRate = saved.audioRate!;
    c.halfRate = saved.halfRate === true;
  } catch { /* storage unavailable */ }
  return c;
}

/** The size asked for belongs to one film: it is not remembered. */
function saveCompression(c: Compression): void {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...c, targetSize: undefined })); } catch { /* storage unavailable */ }
}

export const useBurn = create<BurnState>((set) => ({
  phase: 'idle', path: null, film: null, subs: '', audio: [], compression: loadCompression(), encoder: null, size: 1,
  measure: null, progress: null, startedAt: 0, output: null, result: null, error: null,
  set: (patch) => set(patch),
}));

/** Changes the compression; a target size is dropped with `targetSize: undefined`. */
export function setCompression(patch: Partial<Compression>): void {
  const compression = { ...useBurn.getState().compression, ...patch };
  useBurn.setState({ compression });
  saveCompression(compression);
}

/** Encoders that can write the chosen format on this device. */
export function encodersFor(codec: Compression['codec']): VideoEncoder[] {
  const s = useVideoTools.getState().status;
  return (codec === 'h265' ? s?.hevc : s?.encoders) ?? [];
}

const ENCODER_KEY = 'subconstructor.burnEncoder';

/** The encoder chosen last time, if it can be used; else a graphics card first (many times faster). */
export function preferredEncoder(list: readonly VideoEncoder[]): VideoEncoder | null {
  let saved: string | null = null;
  try { saved = localStorage.getItem(ENCODER_KEY); } catch { /* storage unavailable */ }
  return list.find((e) => e === saved) ?? list.find((e) => e !== 'x264') ?? list[0] ?? null;
}

/** Chooses the encoder and remembers it for next time. */
export function setEncoder(encoder: VideoEncoder): void {
  useBurn.setState({ encoder });
  try { localStorage.setItem(ENCODER_KEY, encoder); } catch { /* storage unavailable */ }
}

/** Switches between H.264 and H.265, choosing an encoder that can write it. */
export function setCodec(codec: Compression['codec']): void {
  const list = encodersFor(codec);
  const { encoder } = useBurn.getState();
  setCompression({ codec });
  if (!encoder || !list.includes(encoder)) useBurn.setState({ encoder: preferredEncoder(list) });
}

let jobId: number | null = null;
/** "Stop" pressed before FFmpeg reported its job id: stopped as soon as it does. */
let stopAsked = false;

/** The language most likely wanted burned in: the newest translation, else any non-reference track. */
export function defaultSubs(): BurnSubs {
  const { tracks, referenceId } = useProject.getState();
  const translated = [...tracks].reverse().find((t) => t.id !== referenceId && t.origin?.from);
  return translated?.id ?? tracks.find((t) => t.id !== referenceId)?.id ?? referenceId ?? 'none';
}

export async function chooseFilm(title: string): Promise<void> {
  const path = await pickFilmPath(title);
  if (path) await openFilm(path);
}

export async function openFilm(path: string): Promise<void> {
  stopMeasure();
  useBurn.setState({ phase: 'probing', path, film: null, error: null, result: null, progress: null, measure: null });
  try {
    const [film, tools] = await Promise.all([probeFilm(path), checkVideoTools()]);
    if (useBurn.getState().path !== path) return;
    if (!film.video) { useBurn.setState({ phase: 'error', film, error: 'noVideo' }); return; }
    rememberFilmPath(path, film.size);
    const st = useProject.getState();
    const refLang = st.tracks.find((t) => t.id === st.referenceId)?.lang;
    const cur = useBurn.getState();
    const subsValid = cur.subs === 'all' || cur.subs === 'none' || st.tracks.some((t) => t.id === cur.subs);
    // H.265 remembered, but nothing here writes it: back to H.264.
    if (cur.compression.codec === 'h265' && !tools?.hevc?.length) setCompression({ codec: 'h264' });
    const encoders = encodersFor(useBurn.getState().compression.codec);
    useBurn.setState({
      phase: 'ready',
      film,
      audio: [defaultAudio(film.audio, refLang)?.index].filter((n) => n !== undefined),
      subs: subsValid && cur.subs ? cur.subs : defaultSubs(),
      encoder: cur.encoder && encoders.includes(cur.encoder) ? cur.encoder : preferredEncoder(encoders),
      size: cur.phase === 'idle' ? useWatch.getState().scale : cur.size,
    });
    // A size asked for another film makes no sense for this one.
    if (cur.compression.targetSize) setCompression({ targetSize: undefined });
  } catch (e) {
    useBurn.setState({ phase: 'error', error: e instanceof Error ? e.message : String(e) || 'probe' });
  }
}

/** The job as it would run now; `subtitles` — whether any are chosen. */
export function currentPlan(b: Pick<BurnState, 'path' | 'film' | 'audio' | 'subs' | 'compression' | 'encoder'> = useBurn.getState()): BurnPlan | null {
  if (!b.path || !b.film?.video || !b.encoder) return null;
  return {
    input: b.path, film: b.film, audio: b.audio, subtitles: b.subs !== 'none', compression: b.compression, encoder: b.encoder,
    canTonemap: !!useVideoTools.getState().status?.tonemap,
  };
}

// ---------------------------------------------------------------- the expected size

/** What the picture's size depends on; null — nothing to measure (copied picture, a size asked for). */
export function measureKey(plan: BurnPlan | null): string | null {
  if (!plan || copiesPicture(plan) || plan.compression.targetSize) return null;
  const c = plan.compression;
  return [plan.input, plan.film.size, plan.encoder, c.codec, c.rf, c.speed, c.halfRate, plan.canTonemap].join('|');
}

/** Rates already measured, by key: going back to earlier settings needs no new measuring. */
const measured = new Map<string, number>();
let measuring: { key: string; stop: AbortController } | null = null;

export function stopMeasure(): void {
  measuring?.stop.abort();
  measuring = null;
  if (useBurn.getState().measure?.phase === 'measuring') useBurn.setState({ measure: null });
}

/** Measures the picture's rate for the current settings (a few seconds on a graphics card). */
export async function measureSize(): Promise<void> {
  const b = useBurn.getState();
  const plan = currentPlan(b);
  const key = measureKey(plan);
  if (!plan || !key || b.phase === 'running') return;
  if (measuring?.key === key) return;
  stopMeasure();
  const known = measured.get(key);
  if (known !== undefined) { useBurn.setState({ measure: { key, phase: 'done', done: 1, total: 1, rate: known } }); return; }
  const sample = samplePlan(plan);
  const total = sample.starts.length;
  if (!total) return;
  const stop = new AbortController();
  const me = { key, stop };
  measuring = me;
  // Only the latest measuring speaks: one stopped for newer settings stays silent.
  const current = () => measuring === me && !stop.signal.aborted;
  const show = (m: Omit<SizeMeasure, 'key' | 'total'>) => useBurn.setState({ measure: { key, total, ...m } });
  show({ phase: 'measuring', done: 0 });
  const hevc = plan.compression.codec === 'h265';
  const onProgress = (done: number) => { if (current()) show({ phase: 'measuring', done }); };
  try {
    let frames: number[][];
    try {
      frames = await sampleSizes(plan.input, sample, hevc, onProgress, stop.signal);
    } catch (e) {
      // Two encoder sessions at once may be one too many for an older graphics card: once more, one at a time.
      if (!current() || sample.parallel === 1 || String(e instanceof Error ? e.message : e) === 'cancelled') throw e;
      frames = await sampleSizes(plan.input, { ...sample, parallel: 1 }, hevc, onProgress, stop.signal);
    }
    const rate = sampledRate(frames, outputFps(plan));
    if (rate === undefined) throw new Error('empty');
    measured.set(key, rate);
    if (current()) show({ phase: 'done', done: total, rate });
  } catch {
    if (current()) show({ phase: 'failed', done: 0 });
  } finally {
    if (measuring === me) measuring = null;
  }
}

/** The measured picture rate for these settings, if known. */
export const measuredRate = (plan: BurnPlan | null) => {
  const key = measureKey(plan);
  return key ? measured.get(key) : undefined;
};

// ---------------------------------------------------------------- subtitles

/** Right-to-left lines for libass: typed-in-visual-order lines turned around, all wrapped in an RTL embedding. */
function burnTextOf(textOf: TextOf, rtlTracks: ReadonlySet<string>, rows: Parameters<TextOf>[0][]): TextOf {
  const visual = new Map([...rtlTracks].map((id) => [id, usesVisualOrder(rows.flatMap((r) => textOf(r, id).split('\n')))]));
  return (row, id) => {
    const text = textOf(row, id);
    if (!rtlTracks.has(id)) return text;
    const v = visual.get(id) ?? false;
    return mapLines(text, (l) => (isVisualOrder(l, v) ? toLogicalOrder(l, v) : embedRtl(l)));
  };
}

/** The subtitles to draw, as an ASS file sized for this film. */
export function subtitlesFor(film: FilmInfo, subs: BurnSubs, size: number): { ass: string; tag: string } | null {
  const st = useProject.getState();
  if (subs === 'none' || !st.run || !film.video) return null;
  const byId = new Map(st.tracks.map((t) => [t.id, t]));
  const order = subs === 'all' ? st.order.filter((id) => byId.has(id)) : byId.has(subs) ? [subs] : [];
  if (!order.length) return null;
  const look: MergedLook = subs === 'all' ? st.look : 'stack';
  const rows = withTiming(st.run.grid, st.timing);
  const rtl = new Set(order.filter((id) => byId.get(id)!.dir === 'rtl'));
  const textOf = burnTextOf(makeTextOf(st.referenceId, st.edits), rtl, rows);
  const { width, height, sar } = film.video;
  const ass = toAss(rows, order, look, textOf, st.baseName || 'SubConstructor', { width, height, sar, size });
  const tag = order.map((id) => byId.get(id)!.lang.split('-')[0].toUpperCase()).join('-');
  return { ass, tag };
}

// ---------------------------------------------------------------- the job

export type StartOutcome = 'started' | 'cancelled' | 'noSpace';

/**
 * Asks where to save (unless `to` is given), checks the disk, starts FFmpeg. `confirmSpace` decides when the disk
 * looks too full. Resolves when the job has ended.
 */
export async function startBurn(texts: { saveTitle: string }, confirmSpace: (free: number, need: number) => Promise<boolean>, to?: string): Promise<StartOutcome> {
  const b = useBurn.getState();
  if (!b.path || !b.film || !b.encoder) return 'cancelled';
  const subtitles = subtitlesFor(b.film, b.subs, b.size);
  // Subtitles were asked for but there are none to draw (the track was removed, nothing aligned): never a silent MP4 without them.
  if (b.subs !== 'none' && !subtitles) { useBurn.setState({ phase: 'error', error: 'noSubs' }); return 'cancelled'; }
  const sep = b.path.includes('\\') ? '\\' : '/';
  const dir = b.path.slice(0, b.path.lastIndexOf(sep));
  const suggested = `${dir}${sep}${outputName(b.path, subtitles?.tag ?? '')}`;
  const output = to ?? await pickOutputPath(suggested, texts.saveTitle);
  if (!output) return 'cancelled';
  if (output.toLowerCase() === b.path.toLowerCase()) { useBurn.setState({ phase: 'error', error: 'same' }); return 'cancelled'; }
  await checkVideoTools();
  const plan: BurnPlan = { ...currentPlan(b)!, subtitles: !!subtitles };
  const estimate = estimateSize(plan, measuredRate(plan));
  // Room for the estimate's error: a guess is rough, a measure is within some per cent.
  const need = estimate.bytes * (estimate.how === 'guess' ? 1.6 : estimate.how === 'measured' ? 1.25 : 1.05);
  const free = await freeSpace(output).catch(() => null);
  if (free !== null && free < need && !(await confirmSpace(free, need))) return 'noSpace';
  // The graphics card and the processor go to the job.
  stopMeasure();
  const passes = burnPasses(plan);
  useBurn.setState({ phase: 'running', output, progress: null, startedAt: Date.now(), result: null, error: null });
  stopAsked = false;
  try {
    const job = await runJob(passes, subtitles ? [{ name: SUBTITLE_FILE, text: subtitles.ass }] : [], output, (progress) => useBurn.setState({ progress }));
    jobId = job.id;
    if (stopAsked) void cancelJob(job.id);
    const end = await job.done;
    jobId = null;
    const last = useBurn.getState().progress;
    if (end.ok) {
      const size = (await fileSize(output).catch(() => null)) ?? last?.size ?? 0;
      useBurn.setState({ phase: 'done', result: { output, size, seconds: (Date.now() - useBurn.getState().startedAt) / 1000 } });
    } else {
      useBurn.setState({ phase: end.error === 'cancelled' ? 'ready' : 'error', error: end.error === 'cancelled' ? null : end.error ?? 'failed' });
    }
  } catch (e) {
    jobId = null;
    useBurn.setState({ phase: 'error', error: e instanceof Error ? e.message : String(e) });
  }
  return 'started';
}

export function cancelBurn(): void {
  stopAsked = true;
  if (jobId !== null) void cancelJob(jobId);
}

/** Keeps or drops a sound track; the first one kept is the main one. */
export function toggleAudio(index: number, on: boolean): void {
  const { audio } = useBurn.getState();
  useBurn.setState({ audio: on ? (audio.includes(index) ? audio : [...audio, index]) : audio.filter((n) => n !== index) });
}

/** Makes a kept track the main one (it plays by default). */
export function makeMainAudio(index: number): void {
  const { audio } = useBurn.getState();
  useBurn.setState({ audio: [index, ...audio.filter((n) => n !== index)] });
}

/** The picture will be copied, not encoded again (no subtitles and it is H.264 already). */
export const burnCopiesPicture = (b: Pick<BurnState, 'film' | 'subs'>) => !!b.film && copiesPicture({ film: b.film, subtitles: b.subs !== 'none' });
