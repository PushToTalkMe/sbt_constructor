/**
 * Timing the subtitles by the open video's sound: which sound tracks it has, the job in the worker, the result,
 * and putting it into the project (all languages, one undo step).
 */
import { create } from 'zustand';
import { LEVEL_RATE, LevelBuilder, rangesFor } from '@core/media/audio/levels';
import { withTiming } from '@core/merge/grid';
import type { SpeechSignal, SyncResult, TimedLine } from '@core/sync/audioSync';
import { cutsToProject, type CutsResult } from '@core/sync/cuts';
import { cutsOnTimeline } from '@core/project';
import { isNonDialogue } from '@core/sync/dialogue';
import { makeTextOf } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { filmPathFor } from '@features/video/filmPath';
import { checkVideoTools } from '@features/video/tools';
import { speechEnergy, videoToolsAvailable } from '@platform/videoTools';
import { useWatch } from './store';

export interface AudioChoice {
  number: number;
  /** Place among the file's sound tracks (FFmpeg's "0:a:N"). */
  index: number;
  codec: string;
  kind: string;
  lang: string;
  name: string;
  isDefault: boolean;
  channels: number;
  sampleRate: number;
  /** AC-3 and PCM always; other formats when the browser decodes them. */
  readable: boolean;
}

type Phase = 'idle' | 'probing' | 'ready' | 'working' | 'done' | 'error';

interface AudioSyncState {
  phase: Phase;
  /** The video the tracks belong to. */
  file: File | null;
  tracks: AudioChoice[];
  track: number | null;
  /** The video's length (seconds), when the file says. */
  duration: number | null;
  stage: 'read' | 'match';
  share: number;
  result: SyncResult | null;
  /** The job looks for cuts (another cut of the film): the whole film is read. */
  cutting: boolean;
  /** Another cut of the film: the pieces found and the lines they refer to (in the order they were matched). */
  cuts: { result: CutsResult; lines: SpokenLine[] } | null;
  /** Error code (MediaError codes, 'cancelled', 'failed', 'noLines', 'otherFile'). */
  error: string | null;
  /**
   * FFmpeg in the Windows app reads the tracks the browser cannot: 'ready' — it is there,
   * 'installable' — it can be installed from the app, 'none' — browser only.
   */
  ffmpeg: 'ready' | 'installable' | 'none';
  choose(track: number): void;
  close(): void;
}

export const useAudioSync = create<AudioSyncState>((set) => ({
  phase: 'idle', file: null, tracks: [], track: null, duration: null, stage: 'read', share: 0, result: null, cutting: false, cuts: null, error: null, ffmpeg: 'none',
  choose: (track) => set({ track, result: null, cuts: null, phase: 'ready', error: null }),
  close: () => { cancelAudioSync(); set({ phase: 'idle', result: null, cuts: null, error: null }); },
}));

/** A line people say, as timed now, and where its reference line is in the reference file (to place cuts by). */
export interface SpokenLine extends TimedLine {
  source: { start: number; end: number } | null;
}

// ---------------------------------------------------------------- the worker

let worker: Worker | null = null;
let nextId = 1;
const handlers = new Map<number, (m: { type: string; result?: unknown; code?: string; stage?: 'read' | 'match'; share?: number }) => void>();

function call<T>(message: Record<string, unknown>, onProgress?: (stage: 'read' | 'match', share: number) => void): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('../../workers/audio.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; type: string }>) => handlers.get(e.data.id)?.(e.data);
    worker.onerror = (e) => {
      e.preventDefault();
      for (const h of handlers.values()) h({ type: 'error', code: 'failed' });
      handlers.clear();
      worker?.terminate();
      worker = null;
    };
  }
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    handlers.set(id, (m) => {
      if (m.type === 'progress') { onProgress?.(m.stage ?? 'read', m.share ?? 0); return; }
      handlers.delete(id);
      if (m.type === 'result') resolve(m.result as T); else reject(new Error(m.code ?? 'failed'));
    });
    worker!.postMessage({ id, ...message });
  });
}

/** The FFmpeg reading in progress (Windows app), stopped together with the worker. */
let ffmpegRead: AbortController | null = null;

export const cancelAudioSync = () => {
  worker?.postMessage({ type: 'cancel', id: 0 });
  ffmpegRead?.abort();
};

/** What FFmpeg can do here for sound the browser cannot read. */
async function ffmpegState(): Promise<AudioSyncState['ffmpeg']> {
  if (!videoToolsAvailable) return 'none';
  const status = await checkVideoTools();
  return status?.found ? 'ready' : status?.canInstall ? 'installable' : 'none';
}

/** The track can be read here: by the browser, or by FFmpeg when it is installed. */
export const canReadTrack = (t: AudioChoice, ffmpeg: AudioSyncState['ffmpeg']) => t.readable || ffmpeg === 'ready';

// ---------------------------------------------------------------- the job

/**
 * Lines people say, as they are timed now (reference text, or another language's where it has none), with where
 * their reference line is in the reference file (cuts are placed by it).
 */
export function spokenLines(): SpokenLine[] {
  const s = useProject.getState();
  if (!s.run) return [];
  const textOf = makeTextOf(s.referenceId, s.edits);
  const ids = [...(s.referenceId ? [s.referenceId] : []), ...s.tracks.map((x) => x.id).filter((id) => id !== s.referenceId)];
  const fileCue = new Map((s.tracks.find((x) => x.id === s.referenceId)?.cues ?? []).map((c) => [c.id, c]));
  // A line of another language only (no reference line): its place on the reference's timeline from its present time.
  const marks = cutsOnTimeline(s.timeCuts, s.timeShift, s.timeScale);
  const toFile = (t: number) => {
    let d = 0;
    for (const m of marks) { if (t >= m.at - 0.5) d = m.delta; else break; }
    return (t - d - s.timeShift) / s.timeScale;
  };
  return withTiming(s.run.grid, s.timing)
    .filter((r) => { const text = ids.map((id) => textOf(r, id)).find((x) => x.trim()) ?? ''; return text && !isNonDialogue(text); })
    .map((r) => {
      const c = r.ref ? fileCue.get(r.ref.id) : undefined;
      return { start: r.start, end: r.end, source: c ? { start: c.start, end: c.end } : { start: toFile(r.start), end: toFile(r.end) } };
    });
}

/** The sound tracks of the open video; the one in the reference's language is chosen first. */
export async function probeAudio(file: File): Promise<void> {
  useAudioSync.setState({ phase: 'probing', file, tracks: [], track: null, result: null, error: null });
  try {
    const [info, ffmpeg] = await Promise.all([call<{ tracks: AudioChoice[]; duration: number | null }>({ type: 'probe', file }), ffmpegState()]);
    if (useAudioSync.getState().file !== file) return;
    const s = useProject.getState();
    const refLang = s.tracks.find((x) => x.id === s.referenceId)?.lang.split('-')[0];
    const inRef = (t: AudioChoice) => !!t.lang && t.lang.split('-')[0] === refLang;
    // The browser's own reading first (no film path needed), FFmpeg for the rest.
    const readable = info.tracks.filter((t) => t.readable);
    const usable = info.tracks.filter((t) => canReadTrack(t, ffmpeg));
    const pick = readable.find(inRef) ?? usable.find(inRef) ?? readable.find((t) => t.isDefault) ?? readable[0] ?? usable.find((t) => t.isDefault) ?? usable[0];
    // No sound at all, or only formats this browser cannot decode (E-AC-3, DTS…) and no FFmpeg: say so at once.
    const error = !info.tracks.length ? 'noAudio' : !pick ? 'codec' : null;
    useAudioSync.setState({ phase: error ? 'error' : 'ready', tracks: info.tracks, track: pick?.number ?? null, duration: info.duration, error, ffmpeg });
  } catch (e) {
    useAudioSync.setState({ phase: 'error', error: e instanceof Error ? e.message : 'failed' });
  }
}

/**
 * `locateTitle` titles the system dialog that asks where the film lies (only for sound FFmpeg has to read,
 * and only once per film).
 */
/**
 * `locateTitle` titles the system dialog that asks where the film lies (only for sound FFmpeg has to read,
 * and only once per film). `cutting` — the video is another cut of the film: the whole film's sound is read and the
 * places where the shift changes are looked for.
 */
export async function runAudioSync(locateTitle = '', cutting = false): Promise<void> {
  const { file, track, tracks } = useAudioSync.getState();
  const choice = tracks.find((t) => t.number === track);
  if (!file || !choice) return;
  const lines = spokenLines();
  if (lines.length < 10) { useAudioSync.setState({ phase: 'error', error: 'noLines' }); return; }
  const timed: TimedLine[] = lines.map((l) => ({ start: l.start, end: l.end }));
  const start = { phase: 'working' as const, stage: 'read' as const, share: 0, result: null, cuts: null, cutting, error: null };
  type CutsAnswer = { base: SyncResult; cuts: CutsResult | null } | null;
  try {
    let answer: SyncResult | CutsAnswer;
    if (choice.readable) {
      useAudioSync.setState(start);
      answer = await call<SyncResult | CutsAnswer>({ type: cutting ? 'cuts' : 'sync', file, track: choice.number, lines: timed }, (stage, share) => useAudioSync.setState({ stage, share }));
    } else {
      const path = await filmPathFor(file, locateTitle);
      if (path === null) return;
      if (path === 'other') { useAudioSync.setState({ phase: 'error', error: 'otherFile' }); return; }
      useAudioSync.setState(start);
      const levels = await levelsByFfmpeg(path, choice, useAudioSync.getState().duration ?? Math.max(60, ...lines.map((l) => l.end)) + 120, cutting);
      useAudioSync.setState({ stage: 'match', share: 1 });
      answer = await call<SyncResult | CutsAnswer>({ type: cutting ? 'matchCuts' : 'match', levels, lines: timed });
    }
    if (!cutting) {
      const result = answer as SyncResult | null;
      useAudioSync.setState(result ? { phase: 'done', result } : { phase: 'error', error: 'noMatch' });
      return;
    }
    const found = answer as CutsAnswer;
    useAudioSync.setState(found?.cuts?.pieces.length
      ? { phase: 'done', result: found.base, cuts: { result: found.cuts, lines } }
      : found ? { phase: 'done', result: found.base } : { phase: 'error', error: 'noMatch' });
  } catch (e) {
    const code = e instanceof Error ? e.message : typeof e === 'string' ? e : 'failed';
    useAudioSync.setState(code === 'cancelled' ? { phase: 'ready' } : { phase: 'error', error: code });
  }
}

/** The voice band measured by FFmpeg (any codec): the same parts of a long film the browser path reads, or all of it. */
async function levelsByFfmpeg(path: string, track: AudioChoice, duration: number, whole = false): Promise<SpeechSignal> {
  const parts = whole ? [] : rangesFor(duration);
  const ranges: Array<[number, number]> = parts.length ? parts.map(([a, b]) => [a, b - a]) : [[0, duration + 60]];
  ffmpegRead = new AbortController();
  const progress = (done: number, total: number) => useAudioSync.setState({ share: total ? done / total : 0 });
  try {
    let energies: Float32Array[];
    try {
      // 5.1 sound: the dialogue is in the centre channel.
      energies = await speechEnergy(path, track.index, ranges, track.channels >= 6, progress, ffmpegRead.signal);
    } catch (e) {
      if (track.channels < 6 || ffmpegRead.signal.aborted) throw e;
      // A six-channel layout without a centre: all channels mixed.
      energies = await speechEnergy(path, track.index, ranges, false, progress, ffmpegRead.signal);
    }
    const builder = new LevelBuilder(duration);
    ranges.forEach(([start], i) => energies[i]?.forEach((e, j) => builder.addEnergy(start + j / LEVEL_RATE, 1 / LEVEL_RATE, e)));
    return builder.result();
  } finally {
    ffmpegRead = null;
  }
}

/**
 * Puts the found timing into the project (every language, one undo step); the viewing offset goes back to 0.
 * With cuts found, the pieces go in: each from its first line on, the lines of missing scenes go.
 */
export async function applyAudioSync(): Promise<void> {
  const { result, cuts } = useAudioSync.getState();
  const reset = () => useWatch.getState().set({ offset: 0 });
  if (cuts && cuts.result.pieces.length > 1) {
    const p = cutsToProject(cuts.result, cuts.lines.map((l) => l.source));
    await useProject.getState().applyCuts(p.scale, p.offset, p.cuts, reset);
  } else if (cuts) {
    await useProject.getState().retimeAll(cuts.result.scale, cuts.result.pieces[0].offset, 'history.sync', reset);
  } else if (result) {
    await useProject.getState().retimeAll(result.scale, result.offset, 'history.sync', reset);
  } else return;
  useAudioSync.setState({ phase: 'idle', result: null, cuts: null });
}

/** Known frame-rate pairs behind a speed difference ("25 → 23.976"), or null. */
export function frameRates(scale: number): { video: string; subs: string } | null {
  const pairs: Array<[number, string, string]> = [
    [23.976 / 25, '25', '23,976'], [25 / 23.976, '23,976', '25'], [24 / 25, '25', '24'], [25 / 24, '24', '25'],
    [23.976 / 24, '24', '23,976'], [24 / 23.976, '23,976', '24'], [25 / 29.97, '29,97', '25'], [29.97 / 25, '25', '29,97'],
  ];
  const hit = pairs.find(([r]) => Math.abs(scale - r) < 0.00025);
  return hit ? { video: hit[1], subs: hit[2] } : null;
}
