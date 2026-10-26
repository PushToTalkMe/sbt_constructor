/**
 * MPEG audio (MP3, MP2) frames in a byte stream: AVI keeps the sound in pieces that ignore frame borders, while a
 * decoder wants whole frames with their times. The time is counted from the frames themselves.
 */

const BITRATES: Record<string, number[]> = {
  // [version 1 | 2][layer 1, 2, 3]
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES = [44100, 48000, 32000];

export interface MpegFrame {
  size: number;
  sampleRate: number;
  samples: number;
  channels: number;
}

/** The MPEG audio frame starting at `at`, or null. */
export function mpegFrameAt(b: Uint8Array, at: number): MpegFrame | null {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return null;
  const ver = (b[at + 1] >> 3) & 3, layer = 4 - ((b[at + 1] >> 1) & 3);
  const brIndex = b[at + 2] >> 4, srIndex = (b[at + 2] >> 2) & 3, pad = (b[at + 2] >> 1) & 1;
  if (ver === 1 || layer === 4 || brIndex === 0 || brIndex === 15 || srIndex === 3) return null;
  const v1 = ver === 3;
  const kbps = BITRATES[`${v1 ? 1 : 2}-${layer}`][brIndex];
  const sampleRate = RATES[srIndex] / (v1 ? 1 : ver === 2 ? 2 : 4);
  const samples = layer === 1 ? 384 : layer === 3 && !v1 ? 576 : 1152;
  const size = layer === 1 ? (Math.floor((12 * kbps * 1000) / sampleRate) + pad) * 4 : Math.floor(((samples / 8) * kbps * 1000) / sampleRate) + pad;
  return { size, sampleRate, samples, channels: ((b[at + 3] >> 6) & 3) === 3 ? 1 : 2 };
}

/** Cuts a stream into frames; each comes with its time, counted from `startAt`. */
export class MpegStream {
  private carry = new Uint8Array(0);
  private next = 0;

  constructor(private readonly onFrame: (time: number, frame: Uint8Array, info: MpegFrame) => void | Promise<void>) {}

  startAt(time: number) { this.next = time; }

  async push(bytes: Uint8Array): Promise<void> {
    const b = this.carry.length ? concat(this.carry, bytes) : bytes;
    let at = 0;
    while (at + 4 <= b.length) {
      const f = mpegFrameAt(b, at);
      // A real frame is followed by another one (or the data ends): random 0xFFE bits are skipped.
      if (!f || f.size < 24 || (at + f.size + 4 <= b.length && !mpegFrameAt(b, at + f.size))) { at++; continue; }
      if (at + f.size > b.length) break;
      await this.onFrame(this.next, b.slice(at, at + f.size), f);
      this.next += f.samples / f.sampleRate;
      at += f.size;
    }
    this.carry = b.slice(at);
    if (this.carry.length > 16384) this.carry = new Uint8Array(0);
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
