/**
 * Subtitles stored as pictures (Blu-ray PGS, DVD VobSub). A film has a thousand or more of them, so a picture keeps
 * its compressed lines and is drawn only when asked (to recognize its text).
 */

export interface PictureSub {
  /** Seconds. */
  start: number;
  end: number;
  /** The frame the picture is placed on (the video's size as the subtitle stream says). */
  frameWidth: number;
  frameHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Shown even when subtitles are off (signs, foreign speech). */
  forced: boolean;
  /** The same picture (bytes and colours) has the same key: its text is recognized once. */
  key: string;
  /** RGBA pixels, width × height. */
  decode(): Uint8ClampedArray;
}

/** FNV-1a over bytes: a short fingerprint of a picture's data. */
export function fingerprint(...parts: Uint8Array[]): string {
  let h = 0x811c9dc5, n = 0;
  for (const b of parts) {
    for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193); }
    n += b.length;
  }
  return `${(h >>> 0).toString(36)}-${n}`;
}

/** Studio-range Y′CbCr (BT.709 for HD pictures, BT.601 for DVD) → RGB. */
export function yccToRgb(y: number, cb: number, cr: number, hd = true): [number, number, number] {
  const Y = 1.164 * (y - 16), Cb = cb - 128, Cr = cr - 128;
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return hd
    ? [clamp(Y + 1.793 * Cr), clamp(Y - 0.213 * Cb - 0.533 * Cr), clamp(Y + 2.112 * Cb)]
    : [clamp(Y + 1.596 * Cr), clamp(Y - 0.392 * Cb - 0.813 * Cr), clamp(Y + 2.017 * Cb)];
}

export const be16 = (b: Uint8Array, p: number) => (b[p] << 8) | b[p + 1];
export const be32 = (b: Uint8Array, p: number) => ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];

/** What text recognition is given: dark letters on white, cut to the text, with where it stood on screen. */
export interface InkImage {
  width: number;
  height: number;
  /** RGBA (grey). */
  pixels: Uint8ClampedArray;
  /** The text stood in the upper third of the frame (a sign, or a line moved up). */
  top: boolean;
}

/**
 * The pictures shown at one moment, as one image for text recognition: placed as on screen (a line may be several
 * pictures), cut to where something is drawn, letters dark on white. Subtitles are light letters with a dark outline:
 * each pixel becomes darker the brighter and the more opaque it is, so the outline and the background turn white.
 * Null when nothing is drawn.
 */
export function inkImage(pictures: readonly PictureSub[], pad = 12): InkImage | null {
  if (!pictures.length) return null;
  const drawn = pictures.map((p) => ({ p, rgba: p.decode() }));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const { p, rgba } of drawn) {
    for (let y = 0; y < p.height; y++) {
      for (let x = 0; x < p.width; x++) {
        if (rgba[(y * p.width + x) * 4 + 3] < 40) continue;
        x0 = Math.min(x0, p.x + x); x1 = Math.max(x1, p.x + x); y0 = Math.min(y0, p.y + y); y1 = Math.max(y1, p.y + y);
      }
    }
  }
  if (x1 < x0) return null;
  const width = x1 - x0 + 1 + 2 * pad, height = y1 - y0 + 1 + 2 * pad;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const { p, rgba } of drawn) {
    for (let y = 0; y < p.height; y++) {
      const ty = p.y + y - y0 + pad;
      if (ty < 0 || ty >= height) continue;
      for (let x = 0; x < p.width; x++) {
        const tx = p.x + x - x0 + pad;
        if (tx < 0 || tx >= width) continue;
        const i = (y * p.width + x) * 4;
        const alpha = rgba[i + 3] / 255, lum = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255;
        const v = 255 - alpha * lum * 255;
        const o = (ty * width + tx) * 4;
        if (v < pixels[o]) { pixels[o] = v; pixels[o + 1] = v; pixels[o + 2] = v; }
      }
    }
  }
  const frameHeight = pictures[0].frameHeight || y1 + 1;
  return { width, height, pixels, top: (y0 + y1) / 2 < frameHeight / 3 };
}

/** Pictures shown together (the same start) as groups, in time order. */
export function byMoment(pictures: readonly PictureSub[]): PictureSub[][] {
  const groups = new Map<number, PictureSub[]>();
  for (const p of pictures) groups.set(p.start, [...(groups.get(p.start) ?? []), p]);
  return [...groups.values()].sort((a, b) => a[0].start - b[0].start);
}

/** Pictures still showing when their stream ended (or without an end): until the next one, at most 5 s. */
export function closeOpenEnds(list: PictureSub[]): PictureSub[] {
  const starts = [...new Set(list.map((p) => p.start))].sort((a, b) => a - b);
  for (const p of list) {
    if (Number.isFinite(p.end) && p.end > p.start) continue;
    const next = starts.find((s) => s > p.start);
    p.end = Math.min(p.start + 5, next ?? Infinity);
  }
  return list;
}
