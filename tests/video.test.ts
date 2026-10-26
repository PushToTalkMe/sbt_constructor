import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assText, toAss } from '../src/core/merge/export';
import type { GridRow } from '../src/core/merge/grid';
import { burnArgs, copiesPicture, estimateSize, outputName, pictureFilters, progressOf, rateCap, type BurnPlan } from '../src/core/video/burn';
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
  const plan = (p: Partial<BurnPlan> = {}): BurnPlan => ({ input: 'C:\\Films\\Фильм 2003.mkv', film: film({}, [ac3, aac]), audio: [0], subtitles: true, quality: 'original', encoder: 'nvenc', canTonemap: true, ...p });

  it('draws subtitles, encodes on the graphics card, turns AC-3 into AAC stereo, index in front', () => {
    const args = burnArgs(plan());
    expect(args.slice(0, 6)).toEqual(['-hwaccel', 'auto', '-i', 'C:\\Films\\Фильм 2003.mkv', '-map', '0:v:0']);
    expect(args).toContain('0:a:0');
    expect(args[args.indexOf('-vf') + 1]).toBe('format=yuv420p,subtitles=f=subs.ass');
    expect(args.join(' ')).toContain('-c:v h264_nvenc -preset p5 -tune hq -rc vbr -cq 19 -b:v 0 -maxrate 9900k -bufsize 19800k');
    expect(args.join(' ')).toContain('-c:a:0 aac -b:a:0 192k -ac:a:0 2 -disposition:a:0 default');
    expect(args.slice(-6)).toEqual(['-movflags', '+faststart', '-max_muxing_queue_size', '4096', '-f', 'mp4']);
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

  it('uses the processor or other graphics cards, compact quality is smaller', () => {
    expect(burnArgs(plan({ encoder: 'x264', quality: 'compact' })).join(' ')).toContain('-c:v libx264 -preset medium -crf 22');
    expect(burnArgs(plan({ encoder: 'qsv' })).join(' ')).toContain('-c:v h264_qsv');
    expect(burnArgs(plan({ encoder: 'amf' })).join(' ')).toContain('-c:v h264_amf');
    expect(rateCap(film(), 'compact')!).toBeLessThan(rateCap(film(), 'original')!);
    // HEVC packs tighter: the same look needs a higher H.264 rate.
    expect(rateCap(film({ codec: 'hevc' }), 'original')!).toBeGreaterThan(rateCap(film(), 'original')!);
    expect(rateCap(film({ bitrate: undefined }), 'original')).toBeUndefined();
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
    expect(args).toContain('-c:a:1 aac -b:a:1 192k -ac:a:1 2 -disposition:a:1 0 -metadata:s:a:1 handler_name=Дубляж');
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

  it('estimates the size from the rate limit', () => {
    const film: FilmInfo = { duration: 100, size: 1e8, container: 'x', audio: [], video: { index: 0, codec: 'h264', width: 1920, height: 1080, sar: 1, fps: 25, bitrate: 8e6, bitDepth: 8, hdr: null, interlaced: false, webReady: true } };
    expect(estimateSize({ film, subtitles: true, quality: 'original', audio: [0] })).toBeCloseTo(((8e6 * 1.1 + 192000) * 100) / 8, -3);
    expect(estimateSize({ film, subtitles: false, quality: 'original', audio: [] })).toBe(1e8);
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
