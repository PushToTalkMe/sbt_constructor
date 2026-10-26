/**
 * Timing subtitles to a video by its sound — no speech recognition, no neural network.
 *
 * The sound gives the voice band's loudness (300–3000 Hz) in 20 ms frames. Speech is told from music and noise by
 * its rhythm: syllables make the level jump several times a second, steady chords and hiss do not. The subtitles
 * give "a line is on screen" and "a line appears here". Where people talk there are lines, so the patterns match
 * when the subtitles are moved to the right place:
 *  1. Rough: for the usual speed differences (25 ↔ 23.976 fps and others) the whole-film patterns are compared at
 *     every shift at once (cross-correlation through the FFT, 0.1 s steps); the strongest match wins.
 *  2. Fine: around that shift, every two-minute stretch matches the starts of its lines with the moments speech
 *     begins (0.02 s steps).
 *  3. A straight line through those local shifts gives the exact speed and shift; stretches that disagree
 *     (a scene with music, a cut) are left out, and how well the rest agree says how much to trust the result.
 * The result maps subtitle time to video time: video = scale × subtitle + offset.
 * On a test film (Russian speech over loud chords, sped up 25/23.976 and moved 3.2 s) it finds the speed to 0.002 %
 * and the shift to 0.05 s.
 */
import { crossCorrelate } from './fft';

export interface SpeechSignal {
  /** Frames per second. */
  rate: number;
  /** Loudness of the voice band per frame (log10 of energy); NaN where the sound was not read. */
  level: Float32Array;
}

export interface TimedLine {
  start: number;
  end: number;
}

export interface SyncPoint {
  /** Video time of the stretch's middle. */
  at: number;
  /** Shift the stretch wants on top of the rough one (seconds). */
  offset: number;
  /** How clearly it wants it (peak above the other shifts, in standard deviations). */
  strength: number;
  /** Part of the straight line (not left out as disagreeing). */
  used: boolean;
}

export type SyncQuality = 'good' | 'fair' | 'poor';

export interface SyncResult {
  /** video = scale × subtitle + offset */
  scale: number;
  offset: number;
  /** The rough match's strength (standard deviations above the other shifts). */
  strength: number;
  /** The rough match alone (usual speed, shift to 0.1 s). */
  rough: { scale: number; offset: number };
  points: SyncPoint[];
  /** Typical disagreement of the stretches with the line (seconds). */
  spread: number;
  quality: SyncQuality;
}

export interface SyncOptions {
  /** Largest shift looked for, seconds. */
  maxShift?: number;
  /** Speed ratios tried (video fps / subtitle fps and back). */
  scales?: readonly number[];
}

/** 25 ↔ 23.976 (PAL speed-up) and 25 ↔ 24; 23.976 ↔ 24 (0.1 %) is found by the fine step. */
export const COMMON_SCALES = [1, 23.976 / 25, 25 / 23.976, 24 / 25, 25 / 24];

const ROUGH_RATE = 10;
const WINDOW = 120;
const FINE_RANGE = 3;

/** Frames on each side over which the syllable rhythm is measured (±80 ms). */
const RHYTHM = 4;

/**
 * Voice activity: how much the voice band's level moves around each frame (its spread over ±80 ms). Syllables move
 * it several times a second; steady music and noise hardly do.
 */
export function speechActivity(s: SpeechSignal): Float32Array {
  const x = s.level, out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let sum = 0, sum2 = 0, n = 0;
    for (let j = Math.max(0, i - RHYTHM); j <= Math.min(x.length - 1, i + RHYTHM); j++) {
      const v = x[j];
      if (!Number.isNaN(v)) { sum += v; sum2 += v * v; n++; }
    }
    out[i] = n > RHYTHM ? Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)) : NaN;
  }
  return out;
}

/** The signal made zero on average over the frames that were read (unread frames stay 0). */
function centered(x: Float32Array): Float32Array {
  let sum = 0, count = 0;
  for (const v of x) if (!Number.isNaN(v)) { sum += v; count++; }
  const mean = count ? sum / count : 0;
  return Float32Array.from(x, (v) => (Number.isNaN(v) ? 0 : v - mean));
}

/** Average of every `k` frames (NaN when none of them was read). */
function downsample(x: Float32Array, k: number): Float32Array {
  const out = new Float32Array(Math.ceil(x.length / k));
  for (let j = 0; j < out.length; j++) {
    let sum = 0, count = 0;
    for (let i = j * k; i < Math.min(x.length, (j + 1) * k); i++) if (!Number.isNaN(x[i])) { sum += x[i]; count++; }
    out[j] = count ? sum / count : NaN;
  }
  return out;
}

/** Lines on screen (1) or not (0) at `rate` frames per second, times multiplied by `scale`. */
function linesSignal(lines: readonly TimedLine[], scale: number, rate: number): Float32Array {
  const last = Math.max(0, ...lines.map((l) => l.end)) * scale;
  const out = new Float32Array(Math.ceil(last * rate) + 1);
  for (const l of lines) {
    const a = Math.max(0, Math.round(l.start * scale * rate)), b = Math.min(out.length, Math.round(l.end * scale * rate));
    out.fill(1, a, Math.max(a, b));
  }
  // Zero on average over the film's span, so only the pattern counts, not how much of the film has lines.
  const first = Math.round(Math.min(...lines.map((l) => l.start)) * scale * rate);
  let sum = 0;
  for (let i = first; i < out.length; i++) sum += out[i];
  const mean = sum / Math.max(1, out.length - first);
  for (let i = first; i < out.length; i++) out[i] -= mean;
  return out;
}

/** Starts of lines as short pulses (a line appears when its speech begins). */
function startsSignal(lines: readonly TimedLine[], scale: number, rate: number): Float32Array {
  const last = Math.max(0, ...lines.map((l) => l.end)) * scale;
  const out = new Float32Array(Math.ceil(last * rate) + 4);
  const pulse = [0.25, 0.75, 1, 0.75, 0.25];
  for (const l of lines) {
    const at = Math.round(l.start * scale * rate);
    pulse.forEach((v, k) => { const i = at + k - 2; if (i >= 0 && i < out.length) out[i] = Math.max(out[i], v); });
  }
  return out;
}

/**
 * Frames by which the activity runs ahead of the sound: it is measured over a window centred on each frame, so it
 * starts rising before the first syllable. Without this the subtitles came out 0.05 s early.
 */
const ONSET_LAG = 2;

/** Where activity rises (speech begins): the rise over 60 ms, nothing for falls. */
export function onsetsOf(act: Float32Array): Float32Array {
  const out = new Float32Array(act.length);
  for (let i = 3 + ONSET_LAG; i < act.length; i++) {
    const a = act[i - ONSET_LAG], b = act[i - ONSET_LAG - 3];
    out[i] = Number.isNaN(a) ? NaN : Number.isNaN(b) ? 0 : Math.max(0, a - b);
  }
  return out;
}

/** Peak position and its strength among the values in [from, to]. */
export function peakOf(values: ArrayLike<number>, from: number, to: number): { at: number; strength: number } {
  let best = from, sum = 0, sum2 = 0, n = 0;
  for (let i = from; i <= to; i++) {
    const v = values[i];
    if (v > values[best]) best = i;
    sum += v; sum2 += v * v; n++;
  }
  const mean = sum / n, sd = Math.sqrt(Math.max(1e-12, sum2 / n - mean * mean));
  // Between frames: the top of a parabola through the peak and its neighbours.
  let at = best;
  if (best > from && best < to) {
    const a = values[best - 1], b = values[best], c = values[best + 1];
    const d = a - 2 * b + c;
    if (d < 0) at = best + (0.5 * (a - c)) / d;
  }
  return { at, strength: (values[best] - mean) / sd };
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

/**
 * A line through the stretches' shifts that a few wrong stretches cannot pull: it starts from the median shift,
 * leaves out what is far from it, then fits a weighted least-squares line to the rest (and repeats).
 */
function robustLine(points: SyncPoint[]): { c: number; d: number; spread: number } {
  const strong = points.map((p) => p.strength >= 3);
  if (!strong.some(Boolean)) return { c: 0, d: 0, spread: Infinity };
  let c = median(points.filter((_, i) => strong[i]).map((p) => p.offset)), d = 0, spread = 0;
  let used = strong;
  for (let round = 0; round < 5; round++) {
    const res = points.map((p) => Math.abs(p.offset - (c + d * p.at)));
    spread = median(points.flatMap((_, i) => (strong[i] ? [res[i]] : []))) * 1.4826;
    const limit = Math.max(0.12, 3 * spread);
    const next = points.map((_, i) => strong[i] && res[i] <= limit);
    if (round > 0 && next.every((u, i) => u === used[i])) break;
    used = next;
    const idx = points.map((_, i) => i).filter((i) => used[i]);
    if (!idx.length) return { c: 0, d: 0, spread: Infinity };
    const w = idx.map((i) => points[i].strength);
    const sw = w.reduce((a, b) => a + b, 0);
    const mx = idx.reduce((s, i, k) => s + w[k] * points[i].at, 0) / sw;
    const my = idx.reduce((s, i, k) => s + w[k] * points[i].offset, 0) / sw;
    const sxx = idx.reduce((s, i, k) => s + w[k] * (points[i].at - mx) ** 2, 0);
    const sxy = idx.reduce((s, i, k) => s + w[k] * (points[i].at - mx) * (points[i].offset - my), 0);
    // A slope needs points spread over time; otherwise only the shift is measured.
    d = idx.length >= 3 && sxx > 0 ? sxy / sxx : 0;
    c = my - d * mx;
  }
  const kept = points.filter((_, i) => used[i]);
  spread = median(kept.map((p) => Math.abs(p.offset - (c + d * p.at)))) * 1.4826;
  points.forEach((p, i) => { p.used = used[i]; });
  return { c, d, spread };
}

/** Finds how the subtitles must be moved (and sped up or slowed down) to sit on the speech of the video. */
export function syncToSpeech(speech: SpeechSignal, lines: readonly TimedLine[], o: SyncOptions = {}): SyncResult | null {
  if (lines.length < 10) return null;
  const maxShift = o.maxShift ?? 600;
  const act = speechActivity(speech);
  const step = Math.max(1, Math.round(speech.rate / ROUGH_RATE));
  const roughRate = speech.rate / step;
  const rough = centered(downsample(act, step));

  // 1. Rough: every usual speed, every shift.
  let best: { scale: number; shift: number; strength: number } | null = null;
  for (const scale of o.scales ?? COMMON_SCALES) {
    const g = linesSignal(lines, scale, roughRate);
    const { values, zero } = crossCorrelate(rough, g);
    const lag = Math.round(maxShift * roughRate);
    const p = peakOf(values, Math.max(0, zero - lag), Math.min(values.length - 1, zero + lag));
    if (!best || p.strength > best.strength) best = { scale, shift: (p.at - zero) / roughRate, strength: p.strength };
  }
  if (!best) return null;

  // 2. Fine: each two-minute stretch of read sound, around the rough shift.
  const g = startsSignal(lines, best.scale, speech.rate);
  const sig = centered(onsetsOf(act));
  const points: SyncPoint[] = [];
  // Strength is judged against a wider range of shifts than the one searched.
  const range = Math.round(FINE_RANGE * speech.rate), wide = Math.round(3 * FINE_RANGE * speech.rate), base = Math.round(best.shift * speech.rate);
  const win = Math.round(WINDOW * speech.rate);
  for (let from = 0; from + win / 2 < sig.length; from += win) {
    const to = Math.min(sig.length, from + win);
    let readFrames = 0;
    for (let i = from; i < to; i++) if (!Number.isNaN(act[i])) readFrames++;
    if (readFrames < (to - from) * 0.6) continue;
    // Enough lines in the stretch to tell shifts apart.
    const lo = (from / speech.rate - best.shift) / best.scale, hi = (to / speech.rate - best.shift) / best.scale;
    if (lines.filter((l) => l.start >= lo && l.end <= hi).length < 6) continue;
    const corr = new Float64Array(2 * wide + 1);
    for (let k = -wide; k <= wide; k++) {
      const shift = base + k;
      let sum = 0;
      for (let i = from; i < to; i++) {
        const j = i - shift;
        if (j >= 0 && j < g.length) sum += sig[i] * g[j];
      }
      corr[k + wide] = sum;
    }
    const near = peakOf(corr, wide - range, wide + range);
    const all = peakOf(corr, 0, corr.length - 1);
    const offset = (base + near.at - wide) / speech.rate - best.shift;
    // The near peak must also be the peak of the wider range to count fully.
    const strength = Math.abs(near.at - all.at) < 2 ? all.strength : all.strength / 2;
    points.push({ at: (from + to) / 2 / speech.rate, offset, strength, used: false });
  }

  // 3. The line through the stretches.
  const { c, d, spread } = robustLine(points);
  const used = points.filter((p) => p.used).length;
  // A stretch at video time T wants video = scale·sub + shift + c + d·T; with T the video time itself:
  // video·(1 − d) = scale·sub + shift + c.
  const scale = best.scale / (1 - d);
  const offset = (best.shift + c) / (1 - d);
  const quality: SyncQuality = best.strength >= 6 && used >= 3 && spread <= 0.15 ? 'good'
    : best.strength >= 4 && used >= 2 && spread <= 0.4 ? 'fair' : 'poor';
  return { scale, offset, strength: best.strength, rough: { scale: best.scale, offset: best.shift }, points, spread: Number.isFinite(spread) ? spread : 0, quality };
}
