/**
 * Test helpers: picture subtitles written the way Blu-ray (PGS .sup) and DVD (SPU packets) store them, from palette
 * pictures — to check the decoders against known pixels and to make sample files.
 */

export interface PalettePicture {
  width: number;
  height: number;
  /** Palette index per pixel. */
  pixels: Uint8Array;
  /** RGBA per palette index (index 0 transparent by convention). */
  palette: Array<[number, number, number, number]>;
}

const u16 = (v: number) => [(v >> 8) & 255, v & 255];
const u32 = (v: number) => [(v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255];

/** RGB → studio-range Y′CbCr (BT.709), as PGS palettes keep colours. */
function ycc(r: number, g: number, b: number): [number, number, number] {
  const y = 16 + 0.1826 * r + 0.6142 * g + 0.062 * b;
  const cb = 128 - 0.1006 * r - 0.3386 * g + 0.4392 * b;
  const cr = 128 + 0.4392 * r - 0.3989 * g - 0.0403 * b;
  return [Math.round(y), Math.round(cb), Math.round(cr)];
}

function pgsRle(p: PalettePicture): number[] {
  const out: number[] = [];
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width;) {
      const c = p.pixels[y * p.width + x];
      let n = 1;
      while (x + n < p.width && p.pixels[y * p.width + x + n] === c && n < 16383) n++;
      if (c !== 0 && n === 1) out.push(c);
      else if (c === 0) out.push(0, ...(n < 64 ? [n] : [0x40 | (n >> 8), n & 255]));
      else out.push(0, ...(n < 64 ? [0x80 | n] : [0xc0 | (n >> 8), n & 255]), c);
      x += n;
    }
    out.push(0, 0);
  }
  return out;
}

/**
 * A .sup file: each subtitle as a display set (composition, window, palette, object, end) at its start, and an empty
 * composition at its end.
 */
export function encodeSup(subs: Array<{ start: number; end: number; x: number; y: number; picture: PalettePicture }>, frame = { width: 1920, height: 1080 }): Uint8Array {
  const out: number[] = [];
  const segment = (time: number, type: number, data: number[]) => out.push(0x50, 0x47, ...u32(Math.round(time * 90000)), ...u32(0), type, ...u16(data.length), ...data);
  let number = 0;
  for (const s of subs) {
    const p = s.picture;
    segment(s.start, 0x16, [...u16(frame.width), ...u16(frame.height), 0x10, ...u16(number++), 0x80, 0, 0, 1, ...u16(0), 0, 0, ...u16(s.x), ...u16(s.y)]);
    segment(s.start, 0x17, [1, 0, ...u16(s.x), ...u16(s.y), ...u16(p.width), ...u16(p.height)]);
    segment(s.start, 0x14, [0, 0, ...p.palette.flatMap(([r, g, b, a], i) => { const [y, cb, cr] = ycc(r, g, b); return [i, y, cr, cb, a]; })]);
    const rle = pgsRle(p);
    segment(s.start, 0x15, [...u16(0), 0, 0xc0, ...[(rle.length + 4) >> 16, ((rle.length + 4) >> 8) & 255, (rle.length + 4) & 255], ...u16(p.width), ...u16(p.height), ...rle]);
    segment(s.start, 0x80, []);
    segment(s.end, 0x16, [...u16(frame.width), ...u16(frame.height), 0x10, ...u16(number++), 0, 0, 0, 0]);
    segment(s.end, 0x80, []);
  }
  return new Uint8Array(out);
}

/** One DVD SPU packet: 2-bit pixels (palette indices 0–3 map to `colors`), shown at 0 and hidden after `seconds`. */
export function encodeSpu(p: PalettePicture, x: number, y: number, seconds: number, colors: [number, number, number, number], alphas: [number, number, number, number]): Uint8Array {
  const fields: number[][] = [[], []];
  for (let f = 0; f < 2; f++) {
    const nibbles: number[] = [];
    for (let row = f; row < p.height; row += 2) {
      for (let col = 0; col < p.width;) {
        const c = p.pixels[row * p.width + col] & 3;
        let n = 1;
        while (col + n < p.width && (p.pixels[row * p.width + col + n] & 3) === c && n < 255) n++;
        const v = (n << 2) | c;
        if (n < 4) nibbles.push(v);
        else if (n < 16) nibbles.push(v >> 4, v & 15);
        else if (n < 64) nibbles.push(0, v >> 4, v & 15);
        else nibbles.push(0, v >> 8, (v >> 4) & 15, v & 15);
        col += n;
      }
      if (nibbles.length & 1) nibbles.push(0);
    }
    for (let i = 0; i < nibbles.length; i += 2) fields[f].push((nibbles[i] << 4) | nibbles[i + 1]);
  }
  const top = 4, bottom = top + fields[0].length, ctrl = bottom + fields[1].length;
  const stopDelay = Math.round((seconds * 90000) / 1024);
  // The first control sequence is 24 bytes; the second (hide) points to itself: the last one.
  const first = [
    ...u16(0), ...u16(ctrl + 24),
    0x03, (colors[3] << 4) | colors[2], (colors[1] << 4) | colors[0],
    0x04, (alphas[3] << 4) | alphas[2], (alphas[1] << 4) | alphas[0],
    0x05, x >> 4, ((x & 15) << 4) | ((x + p.width - 1) >> 8), (x + p.width - 1) & 255, y >> 4, ((y & 15) << 4) | ((y + p.height - 1) >> 8), (y + p.height - 1) & 255,
    0x06, ...u16(top), ...u16(bottom),
    0x01, 0xff,
  ];
  const second = [...u16(stopDelay), ...u16(ctrl + 24), 0x02, 0xff];
  const body = [...fields[0], ...fields[1], ...first, ...second];
  const size = 4 + body.length;
  return new Uint8Array([...u16(size), ...u16(ctrl), ...body]);
}
