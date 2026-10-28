import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assText, toAss } from '../src/core/merge/export';
import type { GridRow } from '../src/core/merge/grid';
import {
  bitsPerPixel, burnArgs, burnPasses, copiesPicture, DEFAULT_COMPRESSION, estimateSize, MIN_BPP, outputName, pictureFilters, pictureRateFor,
  progressOf, qualityNumber, rateCap, sampleArgs, sampledRate, samplePlan, sampleShape, sampleStarts, soundRate, twoPass,
  type BurnPlan, type Compression,
} from '../src/core/video/burn';
import { defaultAudio, fraction, parseProbe, type FilmInfo } from '../src/core/video/probe';

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

/** A film as ffprobe describes it, from a few fields per stream. */
const probe = (streams: object[], format: object = {}) => JSON.stringify({ streams, format: { duration: '7200.0', size: '9000000000', bit_rate: '10000000', format_name: 'matroska,webm', ...format } });

describe('parseProbe', () => {
  it('reads an MKV with 5.1 AC-3 (real ffprobe output)', () => {
    const film = parseProbe(fixture('probe-mkv-ac3.json'));
    expect(film.duration).toBeCloseTo(704.827, 3);
    expect(film.video).toMatchObject({ index: 0, codec: 'h264', width: 160, height: 90, fps: 5, bitDepth: 8, hdr: null, interlaced: false, webReady: true, sar: 1 });
    expect(film.audio).toEqual([expect.objectContaining({ index: 0, codec: 'ac3', channels: 6, layout: '5.1(side)', hasCentre: true, bitrate: 384000 })]);
  });

  it('reads AAC in MP4 and E-AC-3 in MKV', () => {
    expect(parseProbe(fixture('probe-mp4-aac.json')).audio[0]).toMatchObject({ codec: 'aac', channels: 2, hasCentre: false });
    expect(parseProbe(fixture('probe-mkv-eac3.json')).audio[0]).toMatchObject({ codec: 'eac3' });
  });

  it('understands HDR, MKVToolNix bitrates, languages and titles', () => {
    const film = parseProbe(probe([
      { codec_type: 'video', codec_name: 'hevc', width: 3840, height: 1600, pix_fmt: 'yuv420p10le', color_transfer: 'smpte2084', avg_frame_rate: '24000/1001',
        sample_aspect_ratio: '1:1', tags: { 'BPS-eng': '18000000' }, side_data_list: [{ side_data_type: 'DOVI configuration record', dv_profile: 8 }] },
      { codec_type: 'audio', codec_name: 'eac3', channels: 6, channel_layout: '5.1', tags: { language: 'rus', title: 'Дубляж' }, disposition: { default: 1 } },
      { codec_type: 'audio', codec_name: 'dts', channels: 6, channel_layout: '5.1(side)', tags: { LANGUAGE: 'eng' } },
      { codec_type: 'subtitle', codec_name: 'subrip' },
    ]));
    expect(film.video).toMatchObject({ codec: 'hevc', bitDepth: 10, hdr: 'pq', dolbyVision: 8, bitrate: 18_000_000, webReady: false });
    expect(film.video!.fps).toBeCloseTo(23.976, 3);
    expect(film.audio.map((a) => [a.index, a.language, a.title, a.isDefault])).toEqual([[0, 'ru', 'Дубляж', true], [1, 'en', undefined, false]]);
  });

  it('skips cover pictures but counts them in FFmpeg numbering, turns phone videos', () => {
    const film = parseProbe(probe([
      { codec_type: 'video', codec_name: 'mjpeg', width: 600, height: 600, disposition: { attached_pic: 1 } },
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p', side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }] },
    ], { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }));
    expect(film.video).toMatchObject({ index: 1, width: 1080, height: 1920, webReady: false });
  });

  it('estimates the picture bitrate when the file does not say it', () => {
    const film = parseProbe(probe([
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 800, pix_fmt: 'yuv420p' },
      { codec_type: 'audio', codec_name: 'ac3', channels: 6, bit_rate: '640000' },
    ]));
    expect(film.video!.bitrate).toBe(10_000_000 - 640_000);
  });

  it('notices interlaced and anamorphic DVD video', () => {
    const film = parseProbe(probe([{ codec_type: 'video', codec_name: 'mpeg2video', width: 720, height: 576, sample_aspect_ratio: '64:45', field_order: 'tt', pix_fmt: 'yuv420p' }]));
    expect(film.video).toMatchObject({ interlaced: true, webReady: false });
    expect(film.video!.sar).toBeCloseTo(64 / 45, 5);
    expect(fraction('0/0')).toBeUndefined();
  });

  it('keeps the sound in the language of the film’s own subtitles', () => {
    const audio = parseProbe(probe([
      { codec_type: 'video', codec_name: 'h264', width: 2, height: 2 },
      { codec_type: 'audio', codec_name: 'ac3', channels: 6, tags: { language: 'rus' }, disposition: { default: 1 } },
      { codec_type: 'audio', codec_name: 'dts', channels: 6, tags: { language: 'eng' } },
    ])).audio;
    expect(defaultAudio(audio, 'en')?.index).toBe(1);
    expect(defaultAudio(audio, 'fa')?.index).toBe(0);
    expect(defaultAudio(audio)?.index).toBe(0);
  });
});

describe('burnArgs', () => {
  const film = (over: Partial<NonNullable<FilmInfo['video']>> = {}, audio: FilmInfo['audio'] = []): FilmInfo => ({
    duration: 7200, size: 9e9, bitrate: 10e6, container: 'matroska,webm', audio,
    video: { index: 0, codec: 'h264', width: 1920, height: 800, sar: 1, fps: 23.976, bitrate: 9e6, bitDepth: 8, hdr: null, interlaced: false, webReady: true, ...over },
  });
  const ac3 = { index: 0, codec: 'ac3', channels: 6, isDefault: true, hasCentre: true };
  const aac = { index: 1, codec: 'aac', channels: 2, isDefault: false, hasCentre: false };
  const plan = (p: Partial<BurnPlan> = {}, c: Partial<Compression> = {}): BurnPlan => ({
    input: 'C:\\Films\\Фильм 2003.mkv', film: film({}, [ac3, aac]), audio: [0], subtitles: true, encoder: 'nvenc', canTonemap: true, ...p,
    compression: { ...DEFAULT_COMPRESSION, ...c },
  });
  const joined = (p: BurnPlan) => burnArgs(p).join(' ');

  it('draws subtitles, encodes on the graphics card, turns AC-3 into AAC stereo, index in front', () => {
    const args = burnArgs(plan());
    expect(args.slice(0, 6)).toEqual(['-hwaccel', 'auto', '-i', 'C:\\Films\\Фильм 2003.mkv', '-map', '0:v:0']);
    expect(args).toContain('0:a:0');
    expect(args[args.indexOf('-vf') + 1]).toBe('format=yuv420p,subtitles=f=subs.ass');
    // HandBrake's default quality, the rate never far above the source's 9 Mbit/s.
    expect(args.join(' ')).toContain('-c:v h264_nvenc -preset p5 -tune hq -rc vbr -cq 22 -b:v 0 -maxrate 9900k -bufsize 19800k');
    expect(args.join(' ')).toContain('-c:a:0 aac -b:a:0 160k -ac:a:0 2 -disposition:a:0 default');
    expect(args.slice(-6)).toEqual(['-movflags', '+faststart', '-max_muxing_queue_size', '4096', '-f', 'mp4']);
  });

  it('turns RF and speed into each encoder’s own settings', () => {
    expect(joined(plan({ encoder: 'x264' }, { rf: 25, speed: 'fast' }))).toContain('-c:v libx264 -preset fast -crf 25 -maxrate 9900k');
    expect(joined(plan({}, { rf: 18, speed: 'slow' }))).toContain('-preset p7 -tune hq -rc vbr -cq 18');
    expect(joined(plan({}, { speed: 'fast' }))).toContain('-preset p3');
    expect(joined(plan({ encoder: 'qsv' }))).toContain('-c:v h264_qsv -preset medium -global_quality 24 -profile:v high');
    expect(joined(plan({ encoder: 'amf' }, { speed: 'slow' }))).toContain('-c:v h264_amf -quality quality -rc cqp -qp_i 22 -qp_p 24 -qp_b 26');
    expect(qualityNumber('x264', 'h265', 22)).toBe(24);
  });

  it('writes H.265 with each encoder, marked hvc1', () => {
    expect(joined(plan({ encoder: 'x264' }, { codec: 'h265' }))).toContain('-c:v libx265 -preset medium -crf 24 -maxrate 9900k -bufsize 19800k -x265-params log-level=error -profile:v main -tag:v hvc1');
    expect(joined(plan({}, { codec: 'h265' }))).toContain('-c:v hevc_nvenc -preset p5 -tune hq -rc vbr -cq 24');
    expect(joined(plan({ encoder: 'amf' }, { codec: 'h265' }))).not.toContain('-qp_b');
    expect(joined(plan({ encoder: 'qsv' }, { codec: 'h265' }))).toContain('-c:v hevc_qsv');
  });

  it('makes a file of a given size: picture rate from what is left after the sound, two passes on the processor', () => {
    const p = plan({ encoder: 'x264', audio: [0] }, { targetSize: 2 * 1024 ** 3 });
    // 2 GiB over 2 hours minus 160 kbit/s of sound and the container's share.
    const rate = (2 * 1024 ** 3 * 8) / 1.005 / 7200 - 160_000;
    expect(pictureRateFor(p, 2 * 1024 ** 3)).toBeCloseTo(rate, 0);
    expect(twoPass(p)).toBe(true);
    const [first, second] = burnPasses(p);
    expect(first.join(' ')).toContain(`-an -sn -dn -vf format=yuv420p,subtitles=f=subs.ass -c:v libx264 -preset medium -b:v ${Math.round(rate / 1000)}k -pass 1 -passlogfile pass`);
    expect(first.slice(-2)).toEqual(['-f', 'null']);
    expect(second.join(' ')).toContain('-pass 2 -passlogfile pass');
    expect(second.join(' ')).not.toContain('-crf');
    expect(burnPasses(plan({ encoder: 'x264' }, { targetSize: 1e9, codec: 'h265' }))[0].join(' ')).toContain('-x265-params log-level=error:pass=1:stats=pass.log');
    // Graphics cards hold an average rate in one pass.
    const gpu = plan({}, { targetSize: 2 * 1024 ** 3 });
    expect(burnPasses(gpu)).toHaveLength(1);
    expect(joined(gpu)).toMatch(/-rc vbr -b:v \d+k -maxrate \d+k -bufsize \d+k -spatial-aq/);
    expect(joined(gpu)).not.toContain('-cq');
  });

  it('halves 50/60 fps films only when asked and only when they are that fast', () => {
    expect(pictureFilters(plan({ film: film({ fps: 50 }) }, { halfRate: true }))).toContain('framestep=2');
    expect(pictureFilters(plan({ film: film({ fps: 50 }) }))).not.toContain('framestep=2');
    expect(pictureFilters(plan({}, { halfRate: true }))).not.toContain('framestep=2');
  });

  it('sets the AAC rate of re-encoded sound; mono gets less', () => {
    expect(joined(plan({}, { audioRate: 96_000 }))).toContain('-b:a:0 96k');
    expect(soundRate({ ...ac3, channels: 1 }, { audioRate: 192_000 })).toBe(128_000);
    expect(soundRate({ ...aac, bitrate: 256_000 }, { audioRate: 96_000 })).toBe(256_000);
  });

  it('copies H.264 and AAC as they are when there is nothing to draw', () => {
    const args = burnArgs(plan({ subtitles: false, audio: [1] }));
    expect(copiesPicture(plan({ subtitles: false }))).toBe(true);
    expect(args).not.toContain('-hwaccel');
    expect(args).not.toContain('-vf');
    expect(args.join(' ')).toContain('-c:v copy');
    expect(args.join(' ')).toContain('-map 0:a:1');
    expect(args.join(' ')).toContain('-c:a:0 copy');
  });

  it('re-encodes HEVC even without subtitles (browsers may not play it)', () => {
    expect(copiesPicture(plan({ subtitles: false, film: film({ codec: 'hevc', webReady: false }) }))).toBe(false);
  });

  it('turns HDR into ordinary colours, deinterlaces, evens odd sides', () => {
    const filters = pictureFilters(plan({ film: film({ hdr: 'pq', interlaced: true, width: 1919, webReady: false }) }));
    expect(filters[0]).toMatch(/^bwdif/);
    expect(filters.some((f) => f.startsWith('tonemap='))).toBe(true);
    expect(filters).toContain('crop=trunc(iw/2)*2:trunc(ih/2)*2');
    expect(filters.slice(-2)).toEqual(['format=yuv420p', 'subtitles=f=subs.ass']);
    expect(burnArgs(plan({ film: film({ hdr: 'pq' }) })).join(' ')).toContain('-color_primaries bt709 -color_trc bt709 -colorspace bt709');
    expect(pictureFilters(plan({ film: film({ hdr: 'pq' }), canTonemap: false })).some((f) => f.startsWith('tonemap='))).toBe(false);
  });

  it('limits the rate near the source’s', () => {
    // HEVC packs tighter: the same look needs a higher H.264 rate.
    expect(rateCap(film({ codec: 'hevc' }))!).toBeGreaterThan(rateCap(film())!);
    expect(rateCap(film({ bitrate: undefined }))).toBeUndefined();
  });

  it('leaves out the sound when asked', () => {
    const args = burnArgs(plan({ audio: [] }));
    expect(args.filter((a) => a.startsWith('0:a'))).toEqual([]);
    expect(args.some((a) => a.startsWith('-c:a'))).toBe(false);
  });

  it('keeps several sound tracks, the main one first and playing by default', () => {
    const titled = film({}, [{ ...ac3, title: 'Дубляж' }, aac]);
    const args = burnArgs(plan({ film: titled, audio: [1, 0] })).join(' ');
    expect(args).toContain('-map 0:a:1 -map 0:a:0');
    expect(args).toContain('-c:a:0 copy -disposition:a:0 default');
    expect(args).toContain('-c:a:1 aac -b:a:1 160k -ac:a:1 2 -disposition:a:1 0 -metadata:s:a:1 handler_name=Дубляж');
  });
});

describe('burn helpers', () => {
  it('names the output beside the film with the languages', () => {
    expect(outputName('D:\\Кино\\Film.2003.1080p.mkv', 'RU')).toBe('Film.2003.1080p [RU].mp4');
    expect(outputName('/films/a.b.avi', '')).toBe('a.b.mp4');
  });

  it('tells progress, time left and the final size', () => {
    const p = progressOf({ time: 1800, fps: 240, speed: 10, size: 1e9 }, 7200);
    expect(p.share).toBe(0.25);
    expect(p.left).toBe(540);
    expect(p.finalSize).toBe(4e9);
    expect(progressOf({ time: 0, fps: 0, speed: 0, size: 0 }, 7200)).toEqual({ share: 0, left: undefined, finalSize: undefined });
  });

  it('counts two passes: the first is the quick one, the size is known only in the second', () => {
    const first = progressOf({ time: 3600, fps: 400, speed: 16, size: 0, pass: 0, passes: 2 }, 7200, 225);
    expect(first.share).toBeCloseTo(0.15, 5);
    expect(first.finalSize).toBeUndefined();
    expect(first.left).toBeCloseTo((225 * 0.85) / 0.15, 3);
    const second = progressOf({ time: 3600, fps: 100, speed: 4, size: 1e9, pass: 1, passes: 2 }, 7200, 1350);
    expect(second.share).toBeCloseTo(0.65, 5);
    expect(second.finalSize).toBe(2e9);
  });

  const film1080: FilmInfo = {
    duration: 100, size: 1e8, container: 'x', audio: [{ index: 0, codec: 'ac3', channels: 6, isDefault: true, hasCentre: true }],
    video: { index: 0, codec: 'h264', width: 1920, height: 1080, sar: 1, fps: 25, bitrate: 8e6, bitDepth: 8, hdr: null, interlaced: false, webReady: true },
  };
  const sizePlan = (c: Partial<Compression> = {}, subtitles = true) => ({ film: film1080, subtitles, audio: [0], encoder: 'x264' as const, compression: { ...DEFAULT_COMPRESSION, ...c } });

  it('predicts the size from a measured rate, a size asked for, a copied picture, or a guess', () => {
    const measured = estimateSize(sizePlan(), 4e6);
    expect(measured).toMatchObject({ how: 'measured', picture: 4e6, sound: 160_000 });
    expect(measured.bytes).toBeCloseTo(((4e6 + 160_000) * 100 * 1.005) / 8, 0);
    expect(estimateSize(sizePlan({ targetSize: 5e7 })).bytes).toBeCloseTo(5e7, -1);
    expect(estimateSize(sizePlan({}, false)).how).toBe('copy');
    const guess = estimateSize(sizePlan());
    expect(guess.how).toBe('guess');
    // Higher RF — smaller; H.265 — smaller; never above the cap near the source.
    expect(estimateSize(sizePlan({ rf: 28 })).bytes).toBeLessThan(guess.bytes);
    expect(estimateSize(sizePlan({ codec: 'h265' })).bytes).toBeLessThan(guess.bytes);
    expect(estimateSize(sizePlan({ rf: 14 })).picture).toBeLessThanOrEqual(8e6 * 1.1);
  });

  it('tells when a size leaves the picture too little', () => {
    const p = sizePlan();
    expect(bitsPerPixel(p, pictureRateFor(p, 5e7))).toBeGreaterThan(MIN_BPP.h264);
    expect(pictureRateFor(p, 1e6)).toBe(0);
    expect(bitsPerPixel(p, pictureRateFor(p, 3e6))).toBeLessThan(MIN_BPP.h264);
  });

  it('measures the rate from encoded pieces, leaving out each piece’s warm-up', () => {
    // 25 fps; the first frames of a piece are big and do not count.
    const piece = [90_000, 50_000, ...new Array(98).fill(10_000)];
    expect(sampledRate([piece, piece], 25, 2)).toBe(10_000 * 8 * 25);
    expect(sampledRate([[5000, 5000]], 25, 8)).toBe(5000 * 8 * 25);
    expect(sampledRate([], 25)).toBeUndefined();
  });

  it('encodes pieces with the same settings, but quality-driven and without subtitles', () => {
    const { before, after } = sampleArgs({ input: 'f.mkv', ...sizePlan({ targetSize: 5e7, codec: 'h265' }), canTonemap: true }, 100);
    expect(before).toEqual(['-noaccurate_seek']);
    expect(after.join(' ')).toContain('-map 0:v:0 -an -sn -dn -vf format=yuv420p -frames:v 100 -c:v libx265 -preset medium -crf 24');
    expect(after.slice(-2)).toEqual(['-f', 'hevc']);
  });

  it('spreads pieces over the film, the same ones for the same film', () => {
    const starts = sampleStarts(7200, 24, 4, 42);
    expect(starts).toHaveLength(24);
    starts.forEach((s, i) => { expect(s).toBeGreaterThanOrEqual(i * 300); expect(s).toBeLessThanOrEqual((i + 1) * 300 - 4); });
    expect(sampleStarts(7200, 24, 4, 42)).toEqual(starts);
    expect(sampleStarts(7200, 24, 4, 43)).not.toEqual(starts);
    // Short films: fewer pieces; a few seconds: one from the start.
    expect(sampleStarts(60, 24, 4, 1)).toHaveLength(7);
    expect(sampleStarts(5, 24, 4, 1)).toEqual([0]);
    expect(sampleStarts(0, 24, 4, 1)).toEqual([]);
  });

  it('takes fewer pieces on the processor and on big pictures, two at a time on a graphics card', () => {
    const p = { ...sizePlan(), encoder: 'nvenc' as const };
    expect(sampleShape(p)).toEqual({ count: 24, seconds: 4, parallel: 2 });
    expect(sampleShape({ ...p, encoder: 'x264' }).parallel).toBe(1);
    expect(sampleShape({ ...p, film: { ...film1080, video: { ...film1080.video!, width: 3840, height: 2160 } } }).count).toBeLessThan(24);
    const s = samplePlan({ input: 'f.mkv', ...p, canTonemap: true });
    expect(s.frames).toBe(100);
    expect(s.after).toContain('h264_nvenc');
  });
});

describe('ASS for burning in', () => {
  const row = (start: number, end: number, texts: Record<string, string>) => ({ key: `r${start}`, start, end, texts } as unknown as GridRow);
  const rows = [row(1, 2, { ru: 'Привет, <i>Энди</i>!', fa: 'سلام' })];
  const textOf = (r: GridRow, id: string) => (r as unknown as { texts: Record<string, string> }).texts[id] ?? '';

  it('keeps the file version as before (16:9, 1080 lines)', () => {
    const ass = toAss(rows, ['ru', 'fa'], 'stack', textOf);
    expect(ass).toContain('PlayResX: 1920\r\nPlayResY: 1080');
    expect(ass).toContain('Style: T1,Arial,58,&H00FFFFFF,&H000000FF,&H00000000,&H7F000000,0,0,0,0,100,100,0,0,1,3,1,2,60,60,50,1');
  });

  it('sizes the text from the film’s height, narrows letters for wide pixels, finds line direction itself', () => {
    const ass = toAss(rows, ['ru', 'fa'], 'stack', textOf, 'Film', { width: 720, height: 576, sar: 64 / 45, size: 1.2 });
    expect(ass).toContain('PlayResX: 720\r\nPlayResY: 576');
    // 58 × 576/1080 × 1.2 = 37; ScaleX 100/1.42 = 70; outline 3 × 0.533 × 1.2 = 1.92; Encoding −1.
    expect(ass).toContain('Style: T1,Arial,37,&H00FFFFFF,&H000000FF,&H00000000,&H7F000000,0,0,0,0,70,100,0,0,1,1.92,0.64,2,23,23,27,-1');
    expect(ass).toContain('Dialogue: 0,0:00:01.00,0:00:02.00,T1,,0,0,0,,{\\rT1}Привет, {\\i1}Энди{\\i0}!\\N{\\rT2}سلام');
  });

  it('turns tags into ASS overrides and keeps braces of the text visible', () => {
    expect(assText('<i>Hi</i> {laughs} <b>x</b>\n<font color="#ff0000">y</font>')).toBe('{\\i1}Hi{\\i0} (laughs) {\\b1}x{\\b0}\\Ny');
    expect(assText('{\\an8}Top <u>line</u>')).toBe('{\\an8}Top {\\u1}line{\\u0}');
    expect(assText('<\\i>broken')).toBe('broken');
  });
});
