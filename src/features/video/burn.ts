/**
 * "Video with burned-in subtitles": the film chosen on the disk, the options, the FFmpeg job and its result.
 * The subtitles are taken as they are when the job starts (later edits do not change a running job).
 */
import { create } from 'zustand';
import { burnArgs, copiesPicture, estimateSize, outputName, SUBTITLE_FILE, type BurnQuality, type JobProgress, type VideoEncoder } from '@core/video/burn';
import { defaultAudio, type FilmInfo } from '@core/video/probe';
import { toAss, type MergedLook, type TextOf } from '@core/merge/export';
import { withTiming } from '@core/merge/grid';
import { embedRtl, isVisualOrder, mapLines, toLogicalOrder, usesVisualOrder } from '@core/text/layout';
import { makeTextOf } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { useWatch } from '@features/watch/store';
import { cancelJob, fileSize, freeSpace, pickFilmPath, pickOutputPath, probeFilm, runJob } from '@platform/videoTools';
import { rememberFilmPath } from './filmPath';
import { checkVideoTools } from './tools';

/** 'all' — every language as in the merged file; 'none' — only the MP4, no subtitles; else one track id. */
export type BurnSubs = string;

type Phase = 'idle' | 'probing' | 'ready' | 'running' | 'done' | 'error';

export interface BurnResult {
  output: string;
  size: number;
  seconds: number;
}

interface BurnState {
  phase: Phase;
  path: string | null;
  film: FilmInfo | null;
  subs: BurnSubs;
  /** Sound tracks kept, the main one first. */
  audio: number[];
  quality: BurnQuality;
  encoder: VideoEncoder | null;
  /** Text size, 1 — usual (taken from the "Просмотр" tab). */
  size: number;
  progress: JobProgress | null;
  startedAt: number;
  output: string | null;
  result: BurnResult | null;
  /** 'probe', 'noVideo', 'same', 'cancelled' or FFmpeg's own words. */
  error: string | null;
  set(patch: Partial<Pick<BurnState, 'subs' | 'audio' | 'quality' | 'encoder' | 'size'>>): void;
}

export const useBurn = create<BurnState>((set) => ({
  phase: 'idle', path: null, film: null, subs: '', audio: [], quality: 'original', encoder: null, size: 1,
  progress: null, startedAt: 0, output: null, result: null, error: null,
  set: (patch) => set(patch),
}));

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
  useBurn.setState({ phase: 'probing', path, film: null, error: null, result: null, progress: null });
  try {
    const [film, tools] = await Promise.all([probeFilm(path), checkVideoTools()]);
    if (useBurn.getState().path !== path) return;
    if (!film.video) { useBurn.setState({ phase: 'error', film, error: 'noVideo' }); return; }
    rememberFilmPath(path, film.size);
    const st = useProject.getState();
    const refLang = st.tracks.find((t) => t.id === st.referenceId)?.lang;
    const cur = useBurn.getState();
    const subsValid = cur.subs === 'all' || cur.subs === 'none' || st.tracks.some((t) => t.id === cur.subs);
    const encoders = tools?.encoders ?? [];
    useBurn.setState({
      phase: 'ready',
      film,
      audio: [defaultAudio(film.audio, refLang)?.index].filter((n) => n !== undefined),
      subs: subsValid && cur.subs ? cur.subs : defaultSubs(),
      encoder: cur.encoder && encoders.includes(cur.encoder) ? cur.encoder : encoders.find((e) => e !== 'x264') ?? encoders[0] ?? null,
      size: cur.phase === 'idle' ? useWatch.getState().scale : cur.size,
    });
  } catch (e) {
    useBurn.setState({ phase: 'error', error: e instanceof Error ? e.message : String(e) || 'probe' });
  }
}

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
  const plan = { input: b.path, film: b.film, audio: b.audio, subtitles: !!subtitles, quality: b.quality, encoder: b.encoder, canTonemap: !!(await checkVideoTools())?.tonemap };
  const need = estimateSize(plan);
  const free = await freeSpace(output).catch(() => null);
  if (free !== null && free < need * 1.05 && !(await confirmSpace(free, need))) return 'noSpace';
  const args = burnArgs(plan);
  useBurn.setState({ phase: 'running', output, progress: null, startedAt: Date.now(), result: null, error: null });
  stopAsked = false;
  try {
    const job = await runJob(args, subtitles ? [{ name: SUBTITLE_FILE, text: subtitles.ass }] : [], output, (progress) => useBurn.setState({ progress }));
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
