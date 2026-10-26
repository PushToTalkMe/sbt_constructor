import { describe, expect, it } from 'vitest';
import { bytesSource, extractSubtitles, probeMedia } from '../src/core/media';
import { pgsPictures, supSegments } from '../src/core/media/pgs';
import { byMoment, inkImage } from '../src/core/media/pictures';
import { decodeSpu, parseVobSubIdx, vobSubPictures } from '../src/core/media/vobsub';
import { cleanOcrText } from '../src/features/ocr/ocr';
import { encodeSpu, encodeSup, type PalettePicture } from './helpers/pictureEncode';

/** A small picture: a white bar with a black frame on transparent, like a letter with its outline. */
function bar(width: number, height: number): PalettePicture {
  const pixels = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) pixels[y * width + x] = y === 1 || y === height - 2 || x === 1 || x === width - 2 ? 2 : 1;
  return { width, height, pixels, palette: [[0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0, 255]] };
}

describe('Blu-ray subtitles (PGS)', () => {
  it('reads display sets: times, places, colours and transparency', () => {
    const sup = encodeSup([
      { start: 1.5, end: 3.25, x: 400, y: 950, picture: bar(80, 12) },
      { start: 4, end: 6, x: 300, y: 100, picture: bar(200, 70) },
    ]);
    const pics = pgsPictures(supSegments(sup));
    expect(pics.map((p) => [p.start, p.end, p.x, p.y, p.width, p.height, p.frameWidth, p.frameHeight])).toEqual([
      [1.5, 3.25, 400, 950, 80, 12, 1920, 1080], [4, 6, 300, 100, 200, 70, 1920, 1080],
    ]);
    const rgba = pics[0].decode();
    const at = (x: number, y: number) => Array.from(rgba.subarray((y * 80 + x) * 4, (y * 80 + x) * 4 + 4));
    expect(at(0, 0)[3]).toBe(0);                     // transparent
    expect(at(1, 1)[3]).toBe(255);                   // the frame…
    expect(Math.max(...at(1, 1).slice(0, 3))).toBeLessThan(8); // …is black
    expect(Math.min(...at(10, 6).slice(0, 3))).toBeGreaterThan(248); // inside: white
    expect(pics[0].key).not.toBe(pics[1].key);
  });

  it('makes dark text on white for recognition, telling the top of the frame from the bottom', () => {
    const pics = pgsPictures(supSegments(encodeSup([{ start: 0, end: 1, x: 300, y: 100, picture: bar(40, 20) }, { start: 2, end: 3, x: 300, y: 900, picture: bar(40, 20) }])));
    const top = inkImage([pics[0]], 5)!, bottom = inkImage([pics[1]], 5)!;
    expect(top.top).toBe(true);
    expect(bottom.top).toBe(false);
    // Cut to what is drawn (38 × 18 of the 40 × 20) with 5 px around; the outline white, the inside black.
    expect([top.width, top.height]).toEqual([48, 28]);
    expect(top.pixels[(5 * 48 + 5) * 4]).toBe(255);
    expect(top.pixels[(14 * 48 + 20) * 4]).toBeLessThan(10);
  });

  it('puts pictures shown together into one moment', () => {
    const sup = encodeSup([{ start: 1, end: 2, x: 100, y: 950, picture: bar(40, 20) }]);
    const twice = new Uint8Array([...sup, ...encodeSup([{ start: 1, end: 2, x: 400, y: 950, picture: bar(60, 20) }])]);
    const groups = byMoment(pgsPictures(supSegments(twice)));
    expect(groups.length).toBeGreaterThanOrEqual(1);
    expect(inkImage(groups[0])!.width).toBeGreaterThan(40);
  });

  it('opens a .sup file on its own', async () => {
    const sup = encodeSup([{ start: 1, end: 2, x: 100, y: 950, picture: bar(40, 20) }]);
    const info = await probeMedia(bytesSource(sup));
    expect(info.container).toBe('sup');
    expect(info.tracks[0]).toMatchObject({ pictures: 'pgs', kind: 'image' });
    const [got] = await extractSubtitles(bytesSource(sup), info, [1]);
    expect(got.pictures).toHaveLength(1);
  });
});

describe('DVD subtitles (VobSub)', () => {
  const idxText = [
    '# VobSub index file, v7 (do not modify this line!)', 'size: 720x576',
    'palette: 000000, ffffff, 808080, ff0000, 00ff00, 0000ff, ffff00, 00ffff, ff00ff, 101010, 202020, 303030, 404040, 505050, 606060, 707070',
    'id: ru, index: 0', 'delay: 00:00:01:000', 'timestamp: 00:00:10:500, filepos: 000000000',
  ].join('\n');

  it('reads the .idx: size, colours, tracks, times with their delay', () => {
    const idx = parseVobSubIdx(idxText);
    expect([idx.width, idx.height]).toEqual([720, 576]);
    expect(idx.palette[1]).toEqual([255, 255, 255]);
    expect(idx.tracks).toEqual([{ lang: 'ru', index: 0, entries: [{ time: 11.5, filepos: 0 }] }]);
  });

  it('decodes an SPU packet: interlaced 2-bit lines, colours, transparency, place and times', () => {
    const idx = parseVobSubIdx(idxText);
    const picture = bar(90, 24);
    // Pixel 0 → colour 0 transparent, 1 → white, 2 → black (palette entries 1 and 0).
    const spu = encodeSpu(picture, 100, 500, 2.5, [0, 1, 0, 0], [0, 15, 15, 0]);
    const pic = decodeSpu(spu, 10, idx)!;
    expect([pic.x, pic.y, pic.width, pic.height]).toEqual([100, 500, 90, 24]);
    expect(pic.start).toBe(10);
    expect(pic.end).toBeCloseTo(12.5, 1);
    const rgba = pic.decode();
    for (const [x, y, expected] of [[0, 0, 0], [1, 1, 255], [5, 5, 255], [5, 2, 255]] as const) {
      const i = (y * 90 + x) * 4;
      expect(rgba[i + 3]).toBe(expected);
    }
    expect(Array.from(rgba.subarray((5 * 90 + 20) * 4, (5 * 90 + 20) * 4 + 3))).toEqual([255, 255, 255]);
    expect(Array.from(rgba.subarray((1 * 90 + 20) * 4, (1 * 90 + 20) * 4 + 3))).toEqual([0, 0, 0]);
  });

  it('finds the packets in a .sub program stream through the .idx', async () => {
    const spu = encodeSpu(bar(60, 20), 30, 400, 2, [0, 1, 0, 0], [0, 15, 15, 0]);
    // One pack: pack header (MPEG-2), then private stream 1 with substream 0x20 and the packet.
    const pes = [0, 0, 1, 0xbd, ...[(spu.length + 4) >> 8, (spu.length + 4) & 255], 0x81, 0x00, 0x00, 0x20, ...spu];
    const pack = [0, 0, 1, 0xba, 0x44, 0, 4, 0, 4, 1, 1, 0x89, 0xc3, 0xf8, ...pes];
    const sub = new Uint8Array(pack);
    const pics = vobSubPictures(sub, parseVobSubIdx(idxText));
    expect(pics).toHaveLength(1);
    expect(pics[0]).toMatchObject({ start: 11.5, x: 30, y: 400, width: 60, height: 20 });
    const info = await probeMedia(bytesSource(sub), idxText);
    expect(info.container).toBe('vobsub');
    expect(info.tracks[0]).toMatchObject({ lang: 'ru', pictures: 'vobsub' });
    await expect(probeMedia(bytesSource(sub))).rejects.toThrow('needIdx');
  });
});

describe('recognized text', () => {
  it('is tidied: spaces, a bar for I in Latin text, dialogue dashes, spaces between CJK characters', () => {
    expect(cleanOcrText('  —  Hello,  |  am here \n\n  — Yes ', 'en')).toBe('- Hello, I am here\n- Yes');
    expect(cleanOcrText('知 ら な い 言 葉 を', 'ja')).toBe('知らない言葉を');
    expect(cleanOcrText('– Привет', 'ru')).toBe('- Привет');
    expect(cleanOcrText('‚..ориентируются', 'ru')).toBe('...ориентируются');
  });
});
