/**
 * Loudness of the voice band (300–3000 Hz) in 20 ms frames — the only thing timing by sound needs from the audio.
 * Decoded sound goes through two filters; AC-3 gives the band's energy from its own data without decoding.
 */
import type { SpeechSignal } from '../../sync/audioSync';

export const LEVEL_RATE = 50;
const LOW = 300, HIGH = 3000;

/** One second-order filter section (RBJ cookbook), state kept between calls. */
class Biquad {
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  private constructor(private b0: number, private b1: number, private b2: number, private a1: number, private a2: number) {}

  static of(kind: 'low' | 'high', f: number, sampleRate: number): Biquad {
    const w = (2 * Math.PI * f) / sampleRate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;
    const [b0, b1, b2] = kind === 'low' ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2] : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
    return new Biquad(b0 / a0, b1 / a0, b2 / a0, (-2 * cos) / a0, (1 - alpha) / a0);
  }

  step(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/** Collects the band's energy frame by frame over a film of `duration` seconds. */
export class LevelBuilder {
  private readonly sum: Float64Array;
  private readonly count: Float64Array;
  private filters: { rate: number; high: Biquad; low: Biquad } | null = null;

  constructor(duration: number) {
    const n = Math.ceil(duration * LEVEL_RATE) + 1;
    this.sum = new Float64Array(n);
    this.count = new Float64Array(n);
  }

  /** Mono samples from `time` (seconds). Consecutive calls continue the same filters. */
  addPcm(time: number, samples: Float32Array, sampleRate: number): void {
    if (!this.filters || this.filters.rate !== sampleRate) {
      this.filters = { rate: sampleRate, high: Biquad.of('high', LOW, sampleRate), low: Biquad.of('low', HIGH, sampleRate) };
    }
    const { high, low } = this.filters;
    const perFrame = sampleRate / LEVEL_RATE;
    let frame = Math.floor(time * LEVEL_RATE);
    let next = Math.round((frame + 1 - time * LEVEL_RATE) * perFrame);
    let acc = 0, n = 0;
    for (let i = 0; i < samples.length; i++) {
      const y = low.step(high.step(samples[i]));
      acc += y * y; n++;
      if (i + 1 >= next) {
        this.add(frame, acc / n);
        frame++; next += perFrame; acc = 0; n = 0;
      }
    }
    if (n) this.add(frame, acc / n);
  }

  /** The band's energy measured for [time, time + duration) (e.g. from AC-3 exponents). */
  addEnergy(time: number, duration: number, energy: number): void {
    const a = Math.floor(time * LEVEL_RATE), b = Math.max(a + 1, Math.round((time + duration) * LEVEL_RATE));
    for (let f = a; f < b; f++) this.add(f, energy);
  }

  private add(frame: number, energy: number) {
    if (frame < 0 || frame >= this.sum.length || !Number.isFinite(energy)) return;
    this.sum[frame] += energy;
    this.count[frame]++;
  }

  /** Frames with sound read so far (for the progress of a job). */
  get filled(): number {
    let n = 0;
    for (const c of this.count) if (c) n++;
    return n;
  }

  result(): SpeechSignal {
    const level = new Float32Array(this.sum.length);
    for (let i = 0; i < level.length; i++) level[i] = this.count[i] ? Math.log10(this.sum[i] / this.count[i] + 1e-12) : NaN;
    return { rate: LEVEL_RATE, level };
  }
}

/** What to read of a film: all of a short one ([]); eight five-minute parts [start, end] spread over a long one. */
export function rangesFor(duration: number): Array<[number, number]> {
  if (duration <= 45 * 60) return [];
  return Array.from({ length: 8 }, (_, i) => {
    const centre = ((i + 0.5) / 8) * duration;
    return [Math.max(0, centre - 150), centre + 150] as [number, number];
  });
}

/** Several channels (planar) as one: the average. */
export function toMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i];
  for (let i = 0; i < out.length; i++) out[i] /= channels.length;
  return out;
}
