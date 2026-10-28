/**
 * The FFmpeg command that turns a film into an MP4 for the web: the picture keeps its size (and, unless asked, its
 * frame rate), subtitles are drawn into it (libass), the sound becomes AAC, the index goes to the front (plays while
 * loading). How hard the picture is compressed is up to the user, as in HandBrake: a constant quality on the RF
 * scale, or a file size to hit. The expected size is predicted from short encoded pieces of the film.
 * Pure: builds arguments only; the app runs them (src-tauri/src/video.rs adds the output file name).
 */
import { isWebAudio, type FilmAudio, type FilmInfo } from './probe';

/**
 * nvenc — NVIDIA, qsv — Intel, amf — AMD graphics; x264 — the processor (libx264, or libx265 for H.265): slower,
 * a smaller file at the same look.
 */
export type VideoEncoder = 'nvenc' | 'qsv' | 'amf' | 'x264';
/** H.264 plays everywhere; H.265 makes a smaller file at the same look but old devices cannot play it. */
export type VideoCodec = 'h264' | 'h265';
/** Encoder presets: slower ones find a smaller file for the same look. */
export type EncodeSpeed = 'fast' | 'medium' | 'slow';

export interface Compression {
  codec: VideoCodec;
  /**
   * Constant quality on HandBrake's RF scale (libx264's CRF): lower — better picture, bigger file.
   * 18 — no visible loss, 22 — HandBrake's default, 28 — small. Other encoders get their nearest equivalent.
   */
  rf: number;
  /** Bytes: the file is made to this size instead of a quality (two passes on the processor). */
  targetSize?: number;
  speed: EncodeSpeed;
  /** AAC rate of sound that is re-encoded, bits per second (for stereo; mono gets two thirds). */
  audioRate: number;
  /** 50/60 fps films are written at half the rate, like HandBrake's "peak 30". */
  halfRate: boolean;
}

export const RF_MIN = 14;
export const RF_MAX = 32;
/** Named points of the RF scale for quick choice. */
export const QUALITY_LEVELS = [
  { id: 'best', rf: 18 },
  { id: 'handbrake', rf: 22 },
  { id: 'compact', rf: 25 },
  { id: 'small', rf: 28 },
] as const;
export const AUDIO_RATES = [96_000, 128_000, 160_000, 192_000, 256_000] as const;
export const DEFAULT_COMPRESSION: Compression = { codec: 'h264', rf: 22, speed: 'medium', audioRate: 160_000, halfRate: false };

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
  compression: Compression;
  encoder: VideoEncoder;
  /** FFmpeg can convert HDR colours (zscale + tonemap). */
  canTonemap: boolean;
}

/** Codecs that pack the picture about twice as tightly as H.264 does: the same look needs a higher H.264 rate. */
const DENSE = new Set(['hevc', 'av1', 'vp9']);
/** What the MP4 container adds to the streams (the index of every frame): a small share. */
const MUX_OVERHEAD = 0.005;

const ENCODER_NAMES: Record<VideoCodec, Record<VideoEncoder, string>> = {
  h264: { nvenc: 'h264_nvenc', qsv: 'h264_qsv', amf: 'h264_amf', x264: 'libx264' },
  h265: { nvenc: 'hevc_nvenc', qsv: 'hevc_qsv', amf: 'hevc_amf', x264: 'libx265' },
};

/** The picture is copied as it is (no subtitles to draw and it plays in browsers already). */
export const copiesPicture = (p: Pick<BurnPlan, 'film' | 'subtitles'>) => !p.subtitles && !!p.film.video?.webReady;

/** 50/60 fps (and faster) films can be halved. */
export const canHalveRate = (film: FilmInfo) => (film.video?.fps ?? 0) > 31;

/** Frames per second of the new file. */
export function outputFps(plan: Pick<BurnPlan, 'film' | 'compression'>): number {
  const fps = plan.film.video?.fps ?? 25;
  return plan.compression.halfRate && canHalveRate(plan.film) ? fps / 2 : fps;
}

/**
 * Upper limit of the new picture's rate in the quality mode, so a file never grows far beyond the source
 * (re-encoding grain at a high quality can take more than the source did). Bits per second.
 */
export function rateCap(film: FilmInfo): number | undefined {
  const v = film.video;
  if (!v?.bitrate) return undefined;
  return Math.round(v.bitrate * (DENSE.has(v.codec) ? 1.6 : 1.1));
}

/** The encoder's own quality number for an RF: H.265 numbers are a little higher for the same look. */
export function qualityNumber(encoder: VideoEncoder, codec: VideoCodec, rf: number): number {
  // Intel's ICQ scale runs about two steps "better" than x264's CRF.
  const base = encoder === 'qsv' ? rf + 2 : rf;
  return codec === 'h265' ? base + 2 : base;
}

// ---------------------------------------------------------------- sound

/** Bits per second of one kept sound track in the new file. */
export function soundRate(a: FilmAudio, c: Pick<Compression, 'audioRate'>): number {
  if (isWebAudio(a)) return a.bitrate ?? 160_000;
  return a.channels >= 2 ? c.audioRate : Math.round((c.audioRate * 2) / 3 / 1000) * 1000;
}

/** Kept sound tracks, the main one first. */
const keptTracks = (plan: Pick<BurnPlan, 'film' | 'audio'>) =>
  plan.audio.map((n) => plan.film.audio.find((a) => a.index === n)).filter((a): a is FilmAudio => !!a);

/** All kept sound together, bits per second. */
export const allSoundRate = (plan: Pick<BurnPlan, 'film' | 'audio' | 'compression'>) =>
  keptTracks(plan).reduce((sum, a) => sum + soundRate(a, plan.compression), 0);

/** Some kept track is re-encoded to AAC (so its rate is a choice). */
export const reencodesSound = (plan: Pick<BurnPlan, 'film' | 'audio'>) => keptTracks(plan).some((a) => !isWebAudio(a));

// ---------------------------------------------------------------- picture

/** The picture's rate that makes the whole file `targetSize` bytes (sound and container taken off). Bits per second. */
export function pictureRateFor(plan: Pick<BurnPlan, 'film' | 'audio' | 'compression'>, targetSize: number): number {
  const seconds = plan.film.duration || 1;
  return Math.max(0, (targetSize * 8) / (1 + MUX_OVERHEAD) / seconds - allSoundRate(plan));
}

/** Bits per pixel of a frame at a picture rate: below ~0.03 (H.264) films turn visibly soft and blocky. */
export function bitsPerPixel(plan: Pick<BurnPlan, 'film' | 'compression'>, rate: number): number {
  const v = plan.film.video;
  return v ? rate / (v.width * v.height * outputFps(plan)) : 0;
}

/** Lowest sensible bits per pixel for a target size, by codec. */
export const MIN_BPP: Record<VideoCodec, number> = { h264: 0.03, h265: 0.02 };

const kbps = (bps: number) => `${Math.round(bps / 1000)}k`;
/** The lowest picture rate ever asked of an encoder, bits per second. */
const MIN_PICTURE_RATE = 100_000;

/** The encoder and its settings. `pass` — 1 or 2 of a two-pass encode on the processor (for a target size). */
function encoderArgs(plan: BurnPlan, pass?: 1 | 2): string[] {
  const c = plan.compression;
  const hevc = c.codec === 'h265';
  const name = ENCODER_NAMES[c.codec][plan.encoder];
  const q = qualityNumber(plan.encoder, c.codec, c.rf);
  const rate = c.targetSize ? Math.max(MIN_PICTURE_RATE, pictureRateFor(plan, c.targetSize)) : undefined;
  const cap = rate ? undefined : rateCap(plan.film);
  const limit = cap ? ['-maxrate', kbps(cap), '-bufsize', kbps(cap * 2)] : [];
  // Sized by a rate on graphics cards: the average is held, short peaks may go higher.
  const peak = rate ? ['-b:v', kbps(rate), '-maxrate', kbps(rate * 2), '-bufsize', kbps(rate * 4)] : [];
  const profile = ['-profile:v', hevc ? 'main' : 'high'];
  switch (plan.encoder) {
    case 'nvenc': {
      const preset = { fast: 'p3', medium: 'p5', slow: 'p7' }[c.speed];
      const rc = rate ? ['-rc', 'vbr', ...peak] : ['-rc', 'vbr', '-cq', String(q), '-b:v', '0', ...limit];
      return ['-c:v', name, '-preset', preset, '-tune', 'hq', ...rc, '-spatial-aq', '1', '-rc-lookahead', '20', ...profile];
    }
    case 'qsv': {
      const rc = rate ? peak.slice(0, 4) : ['-global_quality', String(q)];
      return ['-c:v', name, '-preset', c.speed, ...rc, ...profile];
    }
    case 'amf': {
      const quality = { fast: 'speed', medium: 'balanced', slow: 'quality' }[c.speed];
      const rc = rate ? ['-rc', 'vbr_peak', ...peak.slice(0, 4)]
        : ['-rc', 'cqp', '-qp_i', String(q), '-qp_p', String(q + 2), ...(hevc ? [] : ['-qp_b', String(q + 4)])];
      return ['-c:v', name, '-quality', quality, ...rc, ...profile];
    }
    case 'x264': {
      if (hevc) {
        const params = ['log-level=error'];
        if (rate && pass) params.push(`pass=${pass}`, 'stats=pass.log');
        const rc = rate ? ['-b:v', kbps(rate)] : ['-crf', String(q), ...limit];
        return ['-c:v', name, '-preset', c.speed, ...rc, '-x265-params', params.join(':'), ...profile];
      }
      const rc = rate ? ['-b:v', kbps(rate), ...(pass ? ['-pass', String(pass), '-passlogfile', 'pass'] : [])] : ['-crf', String(q), ...limit];
      return ['-c:v', name, '-preset', c.speed, ...rc, ...profile];
    }
  }
}

/** Filters in order: deinterlace, fewer frames, HDR → ordinary colours, 8-bit 4:2:0 (what browsers play), subtitles on top. */
export function pictureFilters(plan: Pick<BurnPlan, 'film' | 'subtitles' | 'compression' | 'canTonemap'>): string[] {
  const v = plan.film.video!;
  const out: string[] = [];
  if (v.interlaced) out.push('bwdif=mode=send_frame:deint=interlaced');
  // Every second frame: exact for 50/60 fps, the rate is halved with it.
  if (plan.compression.halfRate && canHalveRate(plan.film)) out.push('framestep=2');
  if (v.hdr && plan.canTonemap) {
    out.push('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv');
  }
  // H.264 in 4:2:0 needs even sides.
  if (v.width % 2 || v.height % 2) out.push('crop=trunc(iw/2)*2:trunc(ih/2)*2');
  out.push('format=yuv420p');
  if (plan.subtitles) out.push(`subtitles=f=${SUBTITLE_FILE}`);
  return out;
}

/** Two passes: a target size on the processor (the first pass measures the whole film, the second spends the bits). */
export const twoPass = (plan: Pick<BurnPlan, 'film' | 'subtitles' | 'compression' | 'encoder'>) =>
  !!plan.compression.targetSize && plan.encoder === 'x264' && !copiesPicture(plan);

/** Arguments of the final (or only) pass. */
export function burnArgs(plan: BurnPlan, pass?: 2): string[] {
  const { film } = plan;
  const v = film.video;
  if (!v) throw new Error('no picture');
  const args: string[] = [];
  const copy = copiesPicture(plan);
  // The graphics card decodes too when it can; frames come back to the processor for the subtitles.
  if (!copy) args.push('-hwaccel', 'auto');
  args.push('-i', plan.input, '-map', `0:v:${v.index}`);
  const tracks = keptTracks(plan);
  for (const a of tracks) args.push('-map', `0:a:${a.index}`);
  args.push('-map_chapters', '0', '-sn', '-dn');
  if (copy) {
    args.push('-c:v', 'copy');
  } else {
    args.push('-vf', pictureFilters(plan).join(','), ...encoderArgs(plan, pass));
    // Apple players want H.265 in MP4 marked "hvc1".
    if (plan.compression.codec === 'h265') args.push('-tag:v', 'hvc1');
    if (v.hdr && plan.canTonemap) args.push('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
  }
  tracks.forEach((a, i) => {
    if (isWebAudio(a)) args.push(`-c:a:${i}`, 'copy');
    else {
      const channels = Math.min(2, a.channels);
      args.push(`-c:a:${i}`, 'aac', `-b:a:${i}`, kbps(soundRate(a, plan.compression)), `-ac:a:${i}`, String(channels));
    }
    // The main track plays by default; players list the others by their names.
    args.push(`-disposition:a:${i}`, i === 0 ? 'default' : '0');
    if (a.title) args.push(`-metadata:s:a:${i}`, `handler_name=${a.title}`);
  });
  args.push('-movflags', '+faststart', '-max_muxing_queue_size', '4096', '-f', 'mp4');
  return args;
}

/** Every FFmpeg run of the job, in order; the app writes the last one into the file, earlier ones into nothing. */
export function burnPasses(plan: BurnPlan): string[][] {
  if (!twoPass(plan)) return [burnArgs(plan)];
  const v = plan.film.video!;
  const first = ['-hwaccel', 'auto', '-i', plan.input, '-map', `0:v:${v.index}`, '-an', '-sn', '-dn',
    '-vf', pictureFilters(plan).join(','), ...encoderArgs(plan, 1), '-f', 'null'];
  return [first, burnArgs(plan, 2)];
}

// ---------------------------------------------------------------- the expected size

/*
 * The size is predicted from pieces of the film encoded with the same settings. Measured against whole films:
 * about 1 % off on an ordinary film, a few per cent on one whose scenes differ in rate a hundredfold. Each piece
 * starts at a keyframe (no time spent decoding up to an exact second), runs a fixed number of frames, and its first
 * frames are left out: a freshly started encoder spends far more on them than it would in the middle of the film.
 */

export interface SampleShape {
  count: number;
  /** Seconds per piece. */
  seconds: number;
  /** Pieces encoded at once: two on a graphics card (its start-up is most of a piece's time), one on the processor. */
  parallel: number;
}

/** How many pieces, how long: fewer on the processor, which is slower, and on big pictures. */
export function sampleShape(plan: Pick<BurnPlan, 'encoder' | 'compression' | 'film'>): SampleShape {
  const v = plan.film.video;
  const big = !!v && v.width * v.height > 2_600_000;
  const shape = plan.encoder !== 'x264' ? { count: 24, seconds: 4, parallel: 2 }
    : plan.compression.codec === 'h265' ? { count: 10, seconds: 3, parallel: 1 }
    : { count: 16, seconds: 4, parallel: 1 };
  return big ? { ...shape, count: Math.ceil(shape.count * 0.6) } : shape;
}

/** Frames left out at the start of each piece (an encoder's warm-up). */
export const WARM_UP_FRAMES = 8;

/** A repeatable random sequence (mulberry32): the same film gets the same pieces. */
function seeded(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Where pieces start, seconds: one in each of `count` equal slices of the film, at a random place inside it (evenly
 * spaced pieces could keep landing on the same kind of scene). A short film gets fewer pieces; a very short one, one.
 */
export function sampleStarts(duration: number, count: number, seconds: number, seed: number): number[] {
  if (duration <= 0) return [];
  const n = Math.max(1, Math.min(count, Math.floor(duration / (seconds * 2))));
  if (n === 1 && duration <= seconds * 2) return [0];
  const random = seeded(seed);
  const slice = duration / n;
  return Array.from({ length: n }, (_, i) =>
    Math.round(Math.max(0, Math.min(duration - seconds - 1, slice * i + Math.max(0, slice - seconds) * random())) * 1000) / 1000);
}

/**
 * The FFmpeg arguments for encoding one piece with the plan's settings: before the input (seek to a keyframe) and
 * after it (filters, encoder, frame count, a raw stream). Subtitles are left out: they barely change the size.
 */
export function sampleArgs(plan: BurnPlan, frames: number): { before: string[]; after: string[] } {
  const v = plan.film.video!;
  const quality = { ...plan, subtitles: false, compression: { ...plan.compression, targetSize: undefined } };
  return {
    before: ['-noaccurate_seek'],
    after: ['-map', `0:v:${v.index}`, '-an', '-sn', '-dn', '-vf', pictureFilters(quality).join(','), '-frames:v', String(frames),
      ...encoderArgs(quality), '-f', plan.compression.codec === 'h265' ? 'hevc' : 'h264'],
  };
}

/** Everything needed to measure: where the pieces start, the arguments, frames per piece. */
export function samplePlan(plan: BurnPlan): { starts: number[]; frames: number; before: string[]; after: string[]; parallel: number } {
  const shape = sampleShape(plan);
  const frames = Math.max(WARM_UP_FRAMES * 3, Math.round(shape.seconds * outputFps(plan)));
  const starts = sampleStarts(plan.film.duration, shape.count, shape.seconds, Math.floor(plan.film.size % 2147483647) || 1);
  return { starts, frames, parallel: shape.parallel, ...sampleArgs(plan, frames) };
}

/** The picture's rate from the pieces' frame sizes (warm-up left out), bits per second. */
export function sampledRate(pieces: ReadonlyArray<readonly number[]>, fps: number, warmUp = WARM_UP_FRAMES): number | undefined {
  let bytes = 0, frames = 0;
  for (const piece of pieces) {
    const kept = piece.slice(Math.min(warmUp, piece.length >> 1));
    for (const b of kept) bytes += b;
    frames += kept.length;
  }
  return frames > 0 && fps > 0 ? (bytes * 8 * fps) / frames : undefined;
}

/** Bits per pixel of x264 at RF 22 "medium" on an ordinary 1080p film; each 6 RF steps halve or double it. */
const GUESS_BPP_22 = 0.06;

/** A rough guess of the picture's rate before anything is measured, bits per second. */
export function guessedRate(plan: Pick<BurnPlan, 'film' | 'compression' | 'encoder'>): number {
  const v = plan.film.video;
  if (!v) return 0;
  const c = plan.compression;
  let bpp = GUESS_BPP_22 * 2 ** ((22 - c.rf) / 6);
  if (c.codec === 'h265') bpp *= 0.7;
  if (plan.encoder !== 'x264') bpp *= 1.3;
  return Math.min(v.width * v.height * outputFps(plan) * bpp, rateCap(plan.film) ?? Infinity);
}

export interface SizeEstimate {
  /** The whole new file, bytes. */
  bytes: number;
  /** Bits per second of the picture and of all sound. */
  picture: number;
  sound: number;
  /** copy — the picture as in the source; target — the size asked for; measured — from encoded pieces; guess — a rough guess. */
  how: 'copy' | 'target' | 'measured' | 'guess';
}

/** The new file's expected size. `measured` — the picture's rate measured on pieces with these settings. */
export function estimateSize(plan: Pick<BurnPlan, 'film' | 'subtitles' | 'compression' | 'audio' | 'encoder'>, measured?: number): SizeEstimate {
  const { film } = plan;
  const seconds = film.duration || 0;
  const sound = allSoundRate(plan);
  const result = (picture: number, how: SizeEstimate['how']): SizeEstimate =>
    ({ bytes: ((picture + sound) * seconds * (1 + MUX_OVERHEAD)) / 8, picture, sound, how });
  if (copiesPicture(plan)) return result(film.video?.bitrate ?? film.bitrate ?? 0, 'copy');
  if (plan.compression.targetSize) return result(pictureRateFor(plan, plan.compression.targetSize), 'target');
  if (measured !== undefined) return result(measured, 'measured');
  return result(guessedRate(plan), 'guess');
}

// ---------------------------------------------------------------- progress

export interface JobProgress {
  /** Seconds of the film done in this pass. */
  time: number;
  fps: number;
  /** Times faster than playback. */
  speed: number;
  /** Bytes written. */
  size: number;
  /** Pass running (from 0) and how many there are. */
  pass?: number;
  passes?: number;
}

/** Share of the time the first of two passes takes (it runs with fast settings). */
const FIRST_PASS_SHARE = 0.3;

/**
 * Share done, seconds left and the expected final size, from FFmpeg's progress report. `elapsed` (seconds since the
 * start) gives the time left of a two-pass job, whose passes run at different speeds.
 */
export function progressOf(p: JobProgress, duration: number, elapsed?: number): { share: number; left?: number; finalSize?: number } {
  const within = duration > 0 ? Math.min(1, Math.max(0, p.time / duration)) : 0;
  const passes = p.passes ?? 1, pass = p.pass ?? 0;
  if (passes <= 1) {
    const left = p.speed > 0 && duration > 0 ? Math.max(0, (duration - p.time) / p.speed) : undefined;
    return { share: within, left, finalSize: within > 0.02 ? p.size / within : undefined };
  }
  const firstShare = FIRST_PASS_SHARE / (passes - 1);
  const share = pass < passes - 1 ? (pass + within) * firstShare : FIRST_PASS_SHARE + within * (1 - FIRST_PASS_SHARE);
  const left = elapsed !== undefined && share > 0.02 ? (elapsed * (1 - share)) / share : undefined;
  const finalSize = pass === passes - 1 && within > 0.02 ? p.size / within : undefined;
  return { share, left, finalSize };
}

/** "Film.2003.1080p.mkv" → "Film.2003.1080p [RU].mp4" (beside the film). */
export function outputName(input: string, tag: string): string {
  const name = input.split(/[\\/]/).pop() ?? 'video';
  const base = name.replace(/\.[^.]+$/, '');
  return `${base}${tag ? ` [${tag}]` : ''}.mp4`;
}
