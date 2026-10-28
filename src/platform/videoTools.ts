/**
 * FFmpeg through the Windows app (src-tauri/src/video.rs): status, install, reading a film, running a conversion,
 * the loudness of speech. Films are read by path from the disk; nothing is copied or uploaded.
 */
import { parseProbe, type FilmInfo } from '@core/video/probe';
import type { JobProgress, VideoEncoder } from '@core/video/burn';
import { isDesktopApp } from './files';

export interface ToolsStatus {
  found: boolean;
  source: 'app' | 'system' | null;
  ffmpeg: string | null;
  ffprobe: string | null;
  version: string | null;
  subtitles: boolean;
  tonemap: boolean;
  /** H.264 encoders that work on this device ("x264" — the processor). */
  encoders: VideoEncoder[];
  /** The same for H.265 ("x264" — the processor's libx265). */
  hevc: VideoEncoder[];
  canInstall: boolean;
  installDir: string;
}

export interface InstallProgress {
  stage: 'download' | 'unpack' | 'check';
  done: number;
  total: number;
}

export const videoToolsAvailable = isDesktopApp;

const core = () => import('@tauri-apps/api/core');
const events = () => import('@tauri-apps/api/event');

export async function getTools(refresh = false): Promise<ToolsStatus> {
  return (await core()).invoke<ToolsStatus>('video_tools', { refresh });
}

export async function installTools(onProgress: (p: InstallProgress) => void): Promise<ToolsStatus> {
  const unlisten = await (await events()).listen<InstallProgress>('video-tools-install', (e) => onProgress(e.payload));
  try {
    return await (await core()).invoke<ToolsStatus>('video_tools_install');
  } finally {
    unlisten();
  }
}

export async function cancelInstall(): Promise<void> {
  await (await core()).invoke('video_tools_install_cancel');
}

export async function removeTools(): Promise<ToolsStatus> {
  return (await core()).invoke<ToolsStatus>('video_tools_remove');
}

export async function probeFilm(path: string): Promise<FilmInfo> {
  return parseProbe(await (await core()).invoke<string>('video_probe', { path }));
}

const newId = () => Math.floor(Math.random() * 0x7fffffff);

export interface RunningJob {
  id: number;
  done: Promise<{ ok: boolean; error?: string }>;
}

interface JobEvent extends JobProgress {
  id: number;
  kind: 'progress' | 'done';
  ok: boolean;
  error: string | null;
}

/**
 * Starts FFmpeg once per pass (the last one writes `output`); `files` (the subtitles) are written beside it.
 * Resolves `done` when the film is written or failed.
 */
export async function runJob(passes: string[][], files: Array<{ name: string; text: string }>, output: string, onProgress: (p: JobProgress) => void): Promise<RunningJob> {
  const id = newId();
  let finish!: (r: { ok: boolean; error?: string }) => void;
  const done = new Promise<{ ok: boolean; error?: string }>((resolve) => { finish = resolve; });
  const unlisten = await (await events()).listen<JobEvent>('video-job', (e) => {
    const ev = e.payload;
    if (ev.id !== id) return;
    if (ev.kind === 'progress') onProgress(ev);
    else {
      unlisten();
      finish({ ok: ev.ok, error: ev.error ?? undefined });
    }
  });
  try {
    await (await core()).invoke('video_run', { id, passes, files, output });
  } catch (error) {
    unlisten();
    throw error;
  }
  return { id, done };
}

export async function cancelJob(id: number): Promise<void> {
  await (await core()).invoke('video_cancel', { id });
}

/**
 * Voice-band energy per 20 ms for parts of one sound track ([start, length] in seconds), decoded by FFmpeg.
 * `centre` takes the centre channel of 5.1 sound (the dialogue) instead of mixing all channels.
 */
export async function speechEnergy(
  path: string, stream: number, ranges: ReadonlyArray<readonly [number, number]>, centre: boolean,
  onProgress: (done: number, total: number) => void, signal?: AbortSignal,
): Promise<Float32Array[]> {
  const id = newId();
  const onAbort = () => void cancelJob(id);
  signal?.addEventListener('abort', onAbort);
  const unlisten = await (await events()).listen<{ id: number; done: number; total: number }>('video-levels', (e) => {
    if (e.payload.id === id) onProgress(e.payload.done, e.payload.total);
  });
  try {
    const raw = await (await core()).invoke<ArrayBuffer>('video_audio_levels', { id, path, stream, ranges, centre });
    const view = new DataView(raw);
    const parts: Float32Array[] = [];
    for (let at = 0; at + 4 <= raw.byteLength;) {
      const n = view.getUint32(at, true);
      at += 4;
      const part = new Float32Array(n);
      for (let i = 0; i < n; i++, at += 4) part[i] = view.getFloat32(at, true);
      parts.push(part);
    }
    return parts;
  } finally {
    unlisten();
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Encodes pieces of the film (starting near `starts` seconds) with the given settings and returns the sizes of every
 * frame of each: the new file's size is predicted from them. Rejects with "cancelled" when `signal` aborts.
 */
export async function sampleSizes(
  path: string, sample: { before: string[]; after: string[]; starts: readonly number[]; parallel: number }, hevc: boolean,
  onProgress: (done: number, total: number) => void, signal?: AbortSignal,
): Promise<number[][]> {
  if (signal?.aborted) throw new Error('cancelled');
  const id = newId();
  const onAbort = () => void cancelJob(id);
  signal?.addEventListener('abort', onAbort);
  const unlisten = await (await events()).listen<{ id: number; done: number; total: number }>('video-sample', (e) => {
    if (e.payload.id === id) onProgress(e.payload.done, e.payload.total);
  });
  try {
    if (signal?.aborted) throw new Error('cancelled');
    const { before, after, starts, parallel } = sample;
    return await (await core()).invoke<number[][]>('video_sample', { id, input: path, before, after, starts, hevc, parallel });
  } finally {
    unlisten();
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function freeSpace(path: string): Promise<number | null> {
  return (await core()).invoke<number | null>('video_free_space', { path });
}

export async function fileSize(path: string): Promise<number | null> {
  return (await core()).invoke<number | null>('video_file_size', { path });
}

export async function revealFile(path: string): Promise<void> {
  await (await core()).invoke('video_reveal', { path });
}

export const VIDEO_EXTENSIONS = ['mkv', 'mp4', 'm4v', 'avi', 'mov', 'webm', 'ts', 'm2ts', 'mts', 'wmv', 'mpg', 'mpeg', 'vob', 'flv', 'ogv'];

/** The system "Open" dialog for a film; resolves with its path. */
export async function pickFilmPath(title: string): Promise<string | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const path = await open({ multiple: false, directory: false, title, filters: [{ name: 'Video', extensions: VIDEO_EXTENSIONS }] });
  return typeof path === 'string' ? path : null;
}

/** The system "Save as" dialog for the new MP4. */
export async function pickOutputPath(defaultPath: string, title: string): Promise<string | null> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const path = await save({ defaultPath, title, filters: [{ name: 'MP4', extensions: ['mp4'] }] });
  return path ?? null;
}
