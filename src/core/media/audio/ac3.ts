/**
 * AC-3 (Dolby Digital) without decoding it. Every frame (1536 samples) starts with a block whose exponents are the
 * spectrum's envelope in 6 dB steps — enough to know how loud the voice band is, and in 5.1 the dialogue channel
 * (centre) is there on its own. Reading them needs no tables of the codec, only its bit syntax (ATSC A/52, 5.4).
 * Browsers cannot decode AC-3, so this is how films with AC-3 sound are timed by their speech.
 */

export interface Ac3Frame {
  sampleRate: number;
  /** Bytes of the whole frame. */
  size: number;
}

const RATES = [48000, 44100, 32000];
const KBPS = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
/** Full-bandwidth channels for each audio coding mode. */
const CHANNELS = [2, 1, 2, 3, 3, 4, 4, 5];

/** The frame starting at `at` (sync word 0x0B77, plain AC-3), or null. */
export function ac3FrameAt(b: Uint8Array, at: number): Ac3Frame | null {
  if (at + 6 > b.length || b[at] !== 0x0b || b[at + 1] !== 0x77) return null;
  const fscod = b[at + 4] >> 6, code = b[at + 4] & 0x3f, bsid = b[at + 5] >> 3;
  if (fscod === 3 || code >= 38 || bsid > 10) return null;
  const kbps = KBPS[code >> 1];
  const words = fscod === 0 ? kbps * 2 : fscod === 2 ? kbps * 3 : Math.floor((kbps * 320) / 147) + (code & 1);
  return { sampleRate: RATES[fscod], size: words * 2 };
}

class Bits {
  private pos = 0;
  constructor(private readonly b: Uint8Array, start: number, private readonly end: number) { this.pos = start * 8; }
  read(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.pos >> 3;
      if (byte >= this.end) throw new RangeError('frame ended');
      v = (v << 1) | ((this.b[byte] >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return v;
  }
  skip(n: number) { this.pos += n; }
}

const LOW_HZ = 300, HIGH_HZ = 3000;

/**
 * Energy of the voice band in the frame's first block: the centre channel when there is one (dialogue lives there),
 * otherwise the average of the full-bandwidth channels. Null for a frame that cannot be read.
 */
export function ac3VoiceEnergy(b: Uint8Array, at: number, frame: Ac3Frame, channel?: number): number | null {
  try {
    const r = new Bits(b, at, at + frame.size);
    r.skip(16 + 16 + 8); // syncword, crc1, fscod + frmsizecod
    r.skip(5 + 3); // bsid, bsmod
    const acmod = r.read(3);
    if ((acmod & 1) && acmod !== 1) r.skip(2); // cmixlev
    if (acmod & 4) r.skip(2); // surmixlev
    if (acmod === 2) r.skip(2); // dsurmod
    const lfeon = r.read(1);
    const mix = () => {
      r.skip(5); // dialnorm
      if (r.read(1)) r.skip(8); // compr
      if (r.read(1)) r.skip(8); // langcod
      if (r.read(1)) r.skip(7); // mixlevel, roomtyp
    };
    mix();
    if (acmod === 0) mix();
    r.skip(2); // copyrightb, origbs
    if (r.read(1)) r.skip(14); // timecod1 / xbsi1
    if (r.read(1)) r.skip(14); // timecod2 / xbsi2
    if (r.read(1)) r.skip((r.read(6) + 1) * 8); // addbsi

    // Audio block 0.
    const nch = CHANNELS[acmod];
    r.skip(nch * 2); // blksw, dithflag
    if (r.read(1)) r.skip(8); // dynrng
    if (acmod === 0 && r.read(1)) r.skip(8); // dynrng2
    const inCpl = new Array<boolean>(nch).fill(false);
    let cplinu = false, cplbegf = 0, cplendf = 0;
    if (r.read(1)) { // cplstre (always set in block 0)
      cplinu = r.read(1) === 1;
      if (cplinu) {
        for (let c = 0; c < nch; c++) inCpl[c] = r.read(1) === 1;
        let phsflginu = 0;
        if (acmod === 2) phsflginu = r.read(1);
        cplbegf = r.read(4);
        cplendf = r.read(4);
        const nsub = 3 + cplendf - cplbegf;
        let nbnd = nsub;
        for (let k = 1; k < nsub; k++) nbnd -= r.read(1);
        const coe: number[] = [];
        for (let c = 0; c < nch; c++) {
          if (!inCpl[c]) { coe.push(0); continue; }
          const e = r.read(1);
          coe.push(e);
          if (e) { r.skip(2); r.skip(nbnd * 8); } // mstrcplco, cplcoexp + cplcomant
        }
        if (acmod === 2 && phsflginu && (coe[0] || coe[1])) r.skip(nbnd);
      }
    }
    if (acmod === 2 && r.read(1)) r.skip(!cplinu || cplbegf > 2 ? 4 : cplbegf > 0 ? 3 : 2); // rematrixing
    const cplexpstr = cplinu ? r.read(2) : 0;
    const chexpstr: number[] = [];
    for (let c = 0; c < nch; c++) chexpstr.push(r.read(2));
    if (lfeon) r.skip(1);
    const chbwcod: number[] = new Array(nch).fill(0);
    for (let c = 0; c < nch; c++) if (chexpstr[c] && !inCpl[c]) chbwcod[c] = r.read(6);
    const cplstrt = cplbegf * 12 + 37;
    if (cplinu && cplexpstr) {
      const size = [0, 3, 6, 12][cplexpstr];
      r.skip(4 + ((((cplendf + 3) * 12 + 37) - cplstrt) / size) * 7);
    }
    // Exponents of each full-bandwidth channel: 4 bits absolute, then groups of three differences in 7 bits.
    const bin = frame.sampleRate / 512;
    const lo = Math.floor(LOW_HZ / bin), hi = Math.ceil(HIGH_HZ / bin);
    const energies: number[] = [];
    for (let c = 0; c < nch; c++) {
      if (!chexpstr[c]) return null; // reuse is not allowed in block 0
      const end = inCpl[c] ? cplstrt : (chbwcod[c] + 12) * 3 + 37;
      const per = [0, 1, 2, 4][chexpstr[c]];
      const groups = chexpstr[c] === 1 ? Math.floor((end - 1) / 3) : chexpstr[c] === 2 ? Math.floor((end + 2) / 6) : Math.floor((end + 8) / 12);
      let exp = r.read(4);
      let energy = lo === 0 ? 4 ** -exp : 0;
      let k = 1;
      for (let g = 0; g < groups; g++) {
        const v = r.read(7);
        for (const d of [Math.floor(v / 25), Math.floor((v % 25) / 5), v % 5]) {
          exp += d - 2;
          for (let rep = 0; rep < per; rep++, k++) if (k >= lo && k < Math.min(hi, end)) energy += 4 ** -Math.max(0, Math.min(24, exp));
        }
      }
      r.skip(2); // gainrng
      energies.push(energy);
    }
    if (channel !== undefined) return energies[channel] ?? null;
    // L C R … : the centre is the second channel of the 3/x modes.
    if (acmod === 3 || acmod === 5 || acmod === 7) return energies[1];
    return energies.reduce((a, x) => a + x, 0) / energies.length;
  } catch {
    return null;
  }
}

/**
 * Cuts a byte stream into AC-3 frames (AVI keeps the sound in pieces that ignore frame borders) and gives the
 * voice band's energy of each, with its time: the time of the piece a frame started in, or the frame count.
 */
export class Ac3Stream {
  private carry = new Uint8Array(0);
  private next: number | null = null;

  constructor(private readonly onFrame: (time: number, duration: number, energy: number | null) => void) {}

  push(bytes: Uint8Array, time?: number): void {
    const b = this.carry.length ? concat(this.carry, bytes) : bytes;
    // A new piece with its own time starts the count again (only when no half frame is waiting).
    if (time !== undefined && !this.carry.length) this.next = time;
    let at = 0;
    while (at + 6 <= b.length) {
      const f = ac3FrameAt(b, at);
      if (!f) { at++; continue; }
      if (at + f.size > b.length) break;
      const duration = 1536 / f.sampleRate;
      if (this.next !== null) {
        this.onFrame(this.next, duration, ac3VoiceEnergy(b, at, f));
        this.next += duration;
      }
      at += f.size;
    }
    this.carry = b.slice(at);
    if (this.carry.length > 8192) this.carry = new Uint8Array(0);
  }

  /** Time of the next frame when no piece says it (a stream without timestamps). */
  startAt(time: number) { this.next = time; }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
