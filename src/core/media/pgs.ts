/**
 * Blu-ray subtitles (HDMV PGS): display sets of segments — composition (which objects where), palette, objects (run-length
 * pictures), end. A composition with objects shows them; the next one (often without objects) takes them away.
 * Read from a .sup file (each segment starts with "PG" and its times) or from Matroska blocks (segments only, the
 * block has the time).
 */
import { be16, be32, closeOpenEnds, fingerprint, yccToRgb, type PictureSub } from './pictures';

export interface PgsSegment {
  type: number;
  data: Uint8Array;
  /** Seconds. */
  time: number;
}

const PDS = 0x14, ODS = 0x15, PCS = 0x16, END = 0x80;

/** Segments of a .sup file ("PG", PTS, DTS, type, size, data). */
export function* supSegments(b: Uint8Array): Generator<PgsSegment> {
  let p = 0;
  while (p + 13 <= b.length) {
    if (b[p] !== 0x50 || b[p + 1] !== 0x47) { p++; continue; }
    const size = be16(b, p + 11);
    yield { type: b[p + 10], data: b.subarray(p + 13, Math.min(b.length, p + 13 + size)), time: be32(b, p + 2) / 90000 };
    p += 13 + size;
  }
}

/** Segments of one Matroska block (type, size, data), all at the block's time. */
export function* blockSegments(b: Uint8Array, time: number): Generator<PgsSegment> {
  let p = 0;
  while (p + 3 <= b.length) {
    const size = be16(b, p + 1);
    yield { type: b[p], data: b.subarray(p + 3, Math.min(b.length, p + 3 + size)), time };
    p += 3 + size;
  }
}

/** A .sup file starts with a segment marker. */
export const isSup = (head: Uint8Array) => head.length >= 13 && head[0] === 0x50 && head[1] === 0x47 && [PCS, PDS, ODS, 0x17, END].includes(head[10]);

/** Run-length picture → palette colours. */
function drawRle(rle: Uint8Array, width: number, height: number, palette: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  let x = 0, y = 0, p = 0;
  const put = (color: number, count: number) => {
    const c = color * 4;
    for (let k = 0; k < count && x < width; k++, x++) {
      const o = (y * width + x) * 4;
      out[o] = palette[c]; out[o + 1] = palette[c + 1]; out[o + 2] = palette[c + 2]; out[o + 3] = palette[c + 3];
    }
  };
  while (p < rle.length && y < height) {
    const b = rle[p++];
    if (b) { put(b, 1); continue; }
    const f = rle[p++];
    if (f === undefined) break;
    if (f === 0) { x = 0; y++; continue; }
    const count = f & 0x40 ? ((f & 0x3f) << 8) | rle[p++] : f & 0x3f;
    const color = f & 0x80 ? rle[p++] : 0;
    put(color, count);
  }
  return out;
}

/** Display sets → pictures with their times. */
export function pgsPictures(segments: Iterable<PgsSegment>): PictureSub[] {
  const palettes = new Map<number, Uint8ClampedArray>();
  const objects = new Map<number, { width: number; height: number; parts: Uint8Array[] }>();
  let composition: { time: number; width: number; height: number; paletteId: number; paletteOnly: boolean; objects: Array<{ id: number; x: number; y: number; forced: boolean }> } | null = null;
  let shown: PictureSub[] = [];
  const out: PictureSub[] = [];
  for (const seg of segments) {
    const d = seg.data;
    if (seg.type === PCS && d.length >= 11) {
      // A new epoch brings its own objects and palettes.
      if (d[7] & 0x80) objects.clear();
      const list: Array<{ id: number; x: number; y: number; forced: boolean }> = [];
      for (let i = 0, p = 11; i < d[10] && p + 8 <= d.length; i++) {
        const flags = d[p + 3];
        list.push({ id: be16(d, p), x: be16(d, p + 4), y: be16(d, p + 6), forced: !!(flags & 0x40) });
        p += flags & 0x80 ? 16 : 8;
      }
      composition = { time: seg.time, width: be16(d, 0), height: be16(d, 2), paletteId: d[9], paletteOnly: d[8] === 0x80, objects: list };
    } else if (seg.type === PDS && d.length >= 2) {
      const palette = palettes.get(d[0]) ?? new Uint8ClampedArray(256 * 4);
      for (let p = 2; p + 5 <= d.length; p += 5) {
        const [r, g, b] = yccToRgb(d[p + 1], d[p + 3], d[p + 2]);
        const o = d[p] * 4;
        palette[o] = r; palette[o + 1] = g; palette[o + 2] = b; palette[o + 3] = d[p + 4];
      }
      palettes.set(d[0], palette);
    } else if (seg.type === ODS && d.length >= 4) {
      const id = be16(d, 0);
      if (d[3] & 0x80) {
        if (d.length >= 11) objects.set(id, { width: be16(d, 7), height: be16(d, 9), parts: [d.subarray(11)] });
      } else objects.get(id)?.parts.push(d.subarray(4));
    } else if (seg.type === END && composition) {
      // A palette change alone (a fade) keeps the pictures that are up.
      if (!composition.paletteOnly) {
        for (const p of shown) p.end = composition.time;
        shown = [];
        const palette = palettes.get(composition.paletteId);
        for (const o of composition.objects) {
          const obj = objects.get(o.id);
          if (!obj || !palette || !obj.width || !obj.height) continue;
          const rle = concat(obj.parts);
          const colours = palette.slice();
          const { width, height } = obj;
          const pic: PictureSub = {
            start: composition.time, end: NaN, frameWidth: composition.width, frameHeight: composition.height,
            x: o.x, y: o.y, width, height, forced: o.forced, key: fingerprint(rle, new Uint8Array(colours.buffer)),
            decode: () => drawRle(rle, width, height, colours),
          };
          out.push(pic);
          shown.push(pic);
        }
      }
      composition = null;
    }
  }
  return closeOpenEnds(out);
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0].slice();
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
