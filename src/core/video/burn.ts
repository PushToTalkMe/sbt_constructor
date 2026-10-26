/**
 * The FFmpeg command that turns a film into an MP4 for the web: the picture keeps its size and frame rate,
 * subtitles are drawn into it (libass), the sound becomes AAC, the index goes to the front (plays while loading).
 * Pure: builds arguments only; the app runs them (src-tauri/src/video.rs adds the output file name).
 */
import { isWebAudio, type FilmInfo } from './probe';

/** "original" — no visible loss, about the size of the source; "compact" — like HandBrake's default, smaller. */
export type BurnQuality = 'original' | 'compact';
/** nvenc — NVIDIA, qsv — Intel, amf — AMD graphics; x264 — the processor (slower, smaller file at the same look). */
export type VideoEncoder = 'nvenc' | 'qsv' | 'amf' | 'x264';

export const SUBTITLE_FILE = 'subs.ass';

export interface BurnPlan {
  input: string;
  film: FilmInfo;
  /**
   * Sound tracks to keep (numbers among the film's sound tracks), the main one first: it plays by default
   * (browsers and Google Drive play only it; VLC, MPC and TV players can switch). Empty — no sound.
   */
  audio: readonly number[];
  /** Draw SUBTITLE_FILE into the picture. Without it the picture is copied when it already plays everywhere. */
  subtitles: boolean;
  quality: BurnQuality;
  encoder: VideoEncoder;
  /** FFmpeg can convert HDR colours (zscale + tonemap). */
  canTonemap: boolean;
}

/** Codecs that pack the picture about twice as tightly as H.264 does: the same look needs a higher H.264 rate. */
const DENSE = new Set(['hevc', 'av1', 'vp9']);

/** The picture is copied as it is (no subtitles to draw and it plays in browsers already). */
export const copiesPicture = (p: Pick<BurnPlan, 'film' | 'subtitles'>) => !p.subtitles && !!p.film.video?.webReady;

/** Upper limit of the new picture's rate, so a file never grows far beyond the source. Bits per second. */
export function rateCap(film: FilmInfo, quality: BurnQuality): number | undefined {
  const v = film.video;
  if (!v?.bitrate) return undefined;
  const dense = DENSE.has(v.codec) ? 1.6 : 1.1;
  return Math.round(v.bitrate * dense * (quality === 'original' ? 1 : 0.6));
}

const kbps = (bps: number) => `${Math.max(500, Math.round(bps / 1000))}k`;

function encoderArgs(plan: BurnPlan): string[] {
  const original = plan.quality === 'original';
  const cap = rateCap(plan.film, plan.quality);
  const limit = cap ? ['-maxrate', kbps(cap), '-bufsize', kbps(cap * 2)] : [];
  switch (plan.encoder) {
    case 'nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', original ? '19' : '24', '-b:v', '0', ...limit,
        '-spatial-aq', '1', '-rc-lookahead', '20', '-profile:v', 'high'];
    case 'qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'slow', '-global_quality', original ? '20' : '25', '-profile:v', 'high'];
    case 'amf': {
      const q = original ? 18 : 23;
      return ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', String(q), '-qp_p', String(q + 2), '-qp_b', String(q + 4), '-profile:v', 'high'];
    }
    case 'x264':
      return ['-c:v', 'libx264', '-preset', original ? 'slow' : 'medium', '-crf', original ? '18' : '22', ...limit, '-profile:v', 'high'];
  }
}

/** Filters in order: deinterlace, HDR → ordinary colours, 8-bit 4:2:0 (what browsers play), subtitles on top. */
export function pictureFilters(plan: BurnPlan): string[] {
  const v = plan.film.video!;
  const out: string[] = [];
  if (v.interlaced) out.push('bwdif=mode=send_frame:deint=interlaced');
  if (v.hdr && plan.canTonemap) {
    out.push('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv');
  }
  // H.264 in 4:2:0 needs even sides.
  if (v.width % 2 || v.height % 2) out.push('crop=trunc(iw/2)*2:trunc(ih/2)*2');
  out.push('format=yuv420p');
  if (plan.subtitles) out.push(`subtitles=f=${SUBTITLE_FILE}`);
  return out;
}

export function burnArgs(plan: BurnPlan): string[] {
  const { film } = plan;
  const v = film.video;
  if (!v) throw new Error('no picture');
  const args: string[] = [];
  const copy = copiesPicture(plan);
  // The graphics card decodes too when it can; frames come back to the processor for the subtitles.
  if (!copy) args.push('-hwaccel', 'auto');
  args.push('-i', plan.input, '-map', `0:v:${v.index}`);
  const tracks = plan.audio.map((n) => film.audio.find((a) => a.index === n)).filter((a) => !!a);
  for (const a of tracks) args.push('-map', `0:a:${a.index}`);
  args.push('-map_chapters', '0', '-sn', '-dn');
  if (copy) {
    args.push('-c:v', 'copy');
  } else {
    args.push('-vf', pictureFilters(plan).join(','), ...encoderArgs(plan));
    if (v.hdr && plan.canTonemap) args.push('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
  }
  tracks.forEach((a, i) => {
    if (isWebAudio(a)) args.push(`-c:a:${i}`, 'copy');
    else {
      const channels = Math.min(2, a.channels);
      args.push(`-c:a:${i}`, 'aac', `-b:a:${i}`, channels === 2 ? '192k' : '128k', `-ac:a:${i}`, String(channels));
    }
    // The main track plays by default; players list the others by their names.
    args.push(`-disposition:a:${i}`, i === 0 ? 'default' : '0');
    if (a.title) args.push(`-metadata:s:a:${i}`, `handler_name=${a.title}`);
  });
  args.push('-movflags', '+faststart', '-max_muxing_queue_size', '4096', '-f', 'mp4');
  return args;
}

/** A rough upper estimate of the new file, bytes: to warn when the disk is too full. */
export function estimateSize(plan: Pick<BurnPlan, 'film' | 'subtitles' | 'quality' | 'audio'>): number {
  const { film } = plan;
  const seconds = film.duration || 0;
  const sound = plan.audio.length * 192_000;
  if (copiesPicture(plan)) return ((film.video?.bitrate ?? (film.bitrate ?? 0)) + sound) * seconds / 8;
  const cap = rateCap(film, plan.quality);
  const picture = cap ?? (film.video ? film.video.width * film.video.height * film.video.fps * (plan.quality === 'original' ? 0.12 : 0.07) : 0);
  return (picture + sound) * seconds / 8;
}

// ---------------------------------------------------------------- progress

export interface JobProgress {
  /** Seconds of the film written. */
  time: number;
  fps: number;
  /** Times faster than playback. */
  speed: number;
  /** Bytes written. */
  size: number;
}

/** Share done, seconds left and the expected final size, from FFmpeg's progress report. */
export function progressOf(p: JobProgress, duration: number): { share: number; left?: number; finalSize?: number } {
  const share = duration > 0 ? Math.min(1, Math.max(0, p.time / duration)) : 0;
  const left = p.speed > 0 && duration > 0 ? Math.max(0, (duration - p.time) / p.speed) : undefined;
  const finalSize = share > 0.02 ? p.size / share : undefined;
  return { share, left, finalSize };
}

/** "Film.2003.1080p.mkv" → "Film.2003.1080p [RU].mp4" (beside the film). */
export function outputName(input: string, tag: string): string {
  const name = input.split(/[\\/]/).pop() ?? 'video';
  const base = name.replace(/\.[^.]+$/, '');
  return `${base}${tag ? ` [${tag}]` : ''}.mp4`;
}
