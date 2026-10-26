/**
 * DVD subtitles (VobSub): the .idx text (picture size, 16 colours, times and places of the pictures in the .sub file)
 * and the pictures themselves (SPU packets: 2-bit pixels in run lengths, two interlaced fields, a control sequence with
 * the colours, transparency, position and display times). In Matroska the .idx is the track's private data and every
 * block is one SPU packet.
 */
import { be16, closeOpenEnds, fingerprint, type PictureSub } from './pictures';

export interface VobSubIndex {
  width: number;
  height: number;
  /** 16 colours, RGB. */
  palette: Array<[number, number, number]>;
  /** Seconds added to every time ("delay:" lines). */
  tracks: Array<{ lang: string; index: number; entries: Array<{ time: number; filepos: number }> }>;
}

const time = (h: string, m: string, s: string, ms: string) => +h * 3600 + +m * 60 + +s + +ms / 1000;

export function parseVobSubIdx(text: string): VobSubIndex {
  const out: VobSubIndex = { width: 720, height: 576, palette: [], tracks: [] };
  let delay = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = /^size:\s*(\d+)\s*x\s*(\d+)/i.exec(line))) { out.width = +m[1]; out.height = +m[2]; }
    else if ((m = /^palette:\s*(.+)$/i.exec(line))) {
      out.palette = m[1].split(',').map((h) => { const v = parseInt(h.trim(), 16) || 0; return [(v >> 16) & 255, (v >> 8) & 255, v & 255] as [number, number, number]; });
    } else if ((m = /^id:\s*([^,]*),\s*index:\s*(\d+)/i.exec(line))) { out.tracks.push({ lang: m[1].trim(), index: +m[2], entries: [] }); delay = 0; }
    else if ((m = /^delay:\s*([+-]?)(\d+):(\d+):(\d+)[:.](\d+)/i.exec(line))) delay += (m[1] === '-' ? -1 : 1) * time(m[2], m[3], m[4], m[5]);
    else if ((m = /^timestamp:\s*(\d+):(\d+):(\d+)[:.](\d+),\s*filepos:\s*([0-9a-f]+)/i.exec(line)) && out.tracks.length) {
      out.tracks.at(-1)!.entries.push({ time: time(m[1], m[2], m[3], m[4]) + delay, filepos: parseInt(m[5], 16) });
    }
  }
  while (out.palette.length < 16) out.palette.push([0, 0, 0]);
  return out;
}

/** One SPU packet shown at `at` seconds → its picture (null when it shows nothing). */
export function decodeSpu(spu: Uint8Array, at: number, idx: Pick<VobSubIndex, 'width' | 'height' | 'palette'>): PictureSub | null {
  if (spu.length < 4) return null;
  const size = Math.min(spu.length, be16(spu, 0));
  let p = be16(spu, 2);
  let start: number | undefined, stop: number | undefined, forced = false;
  let colors = [0, 1, 2, 3], alphas = [0, 15, 15, 15];
  let x1 = 0, x2 = -1, y1 = 0, y2 = -1, top = 0, bottom = 0;
  // Control sequences: each has its delay (in 1024/90000 s) and the place of the next; the last points to itself.
  for (let guard = 0; guard < 64 && p + 4 <= size; guard++) {
    const delay = (be16(spu, p) * 1024) / 90000, next = be16(spu, p + 2);
    let q = p + 4;
    for (let done = false; !done && q < size;) {
      const cmd = spu[q++];
      switch (cmd) {
        case 0x00: forced = true; start ??= delay; break;
        case 0x01: start ??= delay; break;
        case 0x02: stop = delay; break;
        case 0x03: colors = [spu[q + 1] & 15, spu[q + 1] >> 4, spu[q] & 15, spu[q] >> 4]; q += 2; break;
        case 0x04: alphas = [spu[q + 1] & 15, spu[q + 1] >> 4, spu[q] & 15, spu[q] >> 4]; q += 2; break;
        case 0x05:
          x1 = (spu[q] << 4) | (spu[q + 1] >> 4); x2 = ((spu[q + 1] & 15) << 8) | spu[q + 2];
          y1 = (spu[q + 3] << 4) | (spu[q + 4] >> 4); y2 = ((spu[q + 4] & 15) << 8) | spu[q + 5];
          q += 6; break;
        case 0x06: top = be16(spu, q); bottom = be16(spu, q + 2); q += 4; break;
        default: done = true;
      }
    }
    if (next === p || next < 4) break;
    p = next;
  }
  const width = x2 - x1 + 1, height = y2 - y1 + 1;
  if (width <= 0 || height <= 0 || start === undefined || !top) return null;
  const data = spu.slice(0, size);
  const rgba: number[][] = colors.map((c, i) => [...idx.palette[c], alphas[i] * 17]);
  return {
    start: at + start, end: stop !== undefined ? at + stop : NaN, frameWidth: idx.width, frameHeight: idx.height,
    x: x1, y: y1, width, height, forced, key: fingerprint(data, new Uint8Array(rgba.flat())),
    decode: () => drawSpu(data, top, bottom, width, height, rgba),
  };
}

/** The two interlaced fields of 2-bit run lengths → RGBA. */
function drawSpu(data: Uint8Array, top: number, bottom: number, width: number, height: number, colours: number[][]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const fields = [top, bottom];
  for (let f = 0; f < 2; f++) {
    let nib = fields[f] * 2;
    const nibble = () => { const b = data[nib >> 1] ?? 0; const v = nib & 1 ? b & 15 : b >> 4; nib++; return v; };
    for (let y = f; y < height; y += 2) {
      let x = 0;
      while (x < width && nib < data.length * 2) {
        let v = nibble();
        if (v < 0x4) { v = (v << 4) | nibble(); if (v < 0x10) { v = (v << 4) | nibble(); if (v < 0x40) v = (v << 4) | nibble(); } }
        let count = v >> 2;
        const c = colours[v & 3];
        if (count === 0) count = width - x;
        for (let k = 0; k < count && x < width; k++, x++) {
          const o = (y * width + x) * 4;
          out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = c[3];
        }
      }
      // Every line starts on a whole byte.
      if (nib & 1) nib++;
    }
  }
  return out;
}

/** The SPU packet that starts in the pack at `pos` of a .sub file (MPEG program stream, private stream 1). */
function spuAt(sub: Uint8Array, pos: number, stream: number): Uint8Array | null {
  let p = pos, spu: Uint8Array | null = null, filled = 0;
  while (p + 6 <= sub.length) {
    if (sub[p] !== 0 || sub[p + 1] !== 0 || sub[p + 2] !== 1) { p++; continue; }
    const code = sub[p + 3];
    if (code === 0xba) { p += (sub[p + 4] & 0xc0) === 0x40 ? 14 + (sub[p + 13] & 7) : 12; continue; }
    const end = p + 6 + be16(sub, p + 4);
    if (code === 0xbd && p + 9 < sub.length) {
      const payload = p + 9 + sub[p + 8];
      if (sub[payload] === stream) {
        const part = sub.subarray(payload + 1, Math.min(end, sub.length));
        if (!spu) {
          if (part.length < 2) return null;
          spu = new Uint8Array(be16(part, 0));
        }
        const n = Math.min(part.length, spu.length - filled);
        spu.set(part.subarray(0, n), filled);
        filled += n;
        if (filled >= spu.length) return spu;
      }
    }
    p = end;
  }
  return spu && filled >= 4 ? spu : null;
}

/** The pictures of one track of a .idx/.sub pair (`track` — its "index:" number). */
export function vobSubPictures(sub: Uint8Array, idx: VobSubIndex, track = 0): PictureSub[] {
  const t = idx.tracks.find((x) => x.index === track) ?? idx.tracks[0];
  if (!t) return [];
  const out: PictureSub[] = [];
  for (const e of t.entries) {
    const spu = spuAt(sub, e.filepos, 0x20 + t.index);
    const pic = spu && decodeSpu(spu, e.time, idx);
    if (pic) out.push(pic);
  }
  return closeOpenEnds(out);
}

/** A .sub file is an MPEG program stream (pack header first). */
export const isVobSubSub = (head: Uint8Array) => head.length >= 4 && head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0xba;
