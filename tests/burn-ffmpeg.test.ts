/**
 * The burn command run by a real FFmpeg on tiny generated clips (skipped when FFmpeg is not installed):
 * the arguments are accepted, the MP4 plays in browsers (H.264 4:2:0, AAC, index first), the size is kept,
 * the subtitles really are in the picture.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { toAss } from '../src/core/merge/export';
import type { GridRow } from '../src/core/merge/grid';
import { burnPasses, DEFAULT_COMPRESSION, sampleArgs, SUBTITLE_FILE, type BurnPlan } from '../src/core/video/burn';
import { parseProbe } from '../src/core/video/probe';

const hasFfmpeg = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const dir = hasFfmpeg ? fs.mkdtempSync(path.join(os.tmpdir(), 'burn-test-')) : '';
afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

const ffmpeg = (args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
const probeJson = (file: string) => execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { cwd: dir, encoding: 'utf8' });

/** Grey pixels of one frame (to compare pictures). */
const frame = (file: string, at: number, w: number, h: number) =>
  execFileSync('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h},format=gray`, '-f', 'rawvideo', '-'], { cwd: dir, maxBuffer: 1 << 24 });

const row = (start: number, end: number, text: string) => ({ key: `r${start}`, start, end, text } as unknown as GridRow);
const textOf = (r: GridRow) => (r as unknown as { text: string }).text;

const NULL_SINK = process.platform === 'win32' ? 'NUL' : '/dev/null';

/** Runs the plan like the app does: FFmpeg in a folder with subs.ass, every pass, the last one writing `out`. */
function burn(input: string, out: string, rows: GridRow[] | null, over: Partial<BurnPlan> = {}) {
  const film = parseProbe(probeJson(input));
  if (rows) fs.writeFileSync(path.join(dir, SUBTITLE_FILE), toAss(rows, ['x'], 'stack', textOf, 'test', { width: film.video!.width, height: film.video!.height, sar: film.video!.sar }));
  const plan: BurnPlan = { input, film, audio: film.audio.length ? [0] : [], subtitles: !!rows, compression: { ...DEFAULT_COMPRESSION, rf: 18 }, encoder: 'x264', canTonemap: true, ...over };
  const passes = burnPasses(plan);
  passes.forEach((args, i) => ffmpeg(['-nostdin', ...args, i === passes.length - 1 ? out : NULL_SINK]));
  return { film, out: parseProbe(probeJson(out)), bytes: fs.readFileSync(path.join(dir, out)), passes: passes.length };
}

describe.skipIf(!hasFfmpeg)('burning with FFmpeg', () => {
  it('draws subtitles into a wide H.264 film with 5.1 AC-3, keeps the size, makes a web MP4', () => {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=640x268:r=24:d=3', '-f', 'lavfi', '-i', 'sine=f=300:d=3', '-filter_complex', '[1]pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0[a]',
      '-map', '0', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'ac3', 'wide.mkv']);
    const { film, out, bytes } = burn('wide.mkv', 'wide.mp4', [row(0.5, 2.5, 'Привет, <i>Энди</i>!\n- سلام')]);
    expect(out.video).toMatchObject({ codec: 'h264', width: 640, height: 268, webReady: true });
    expect(out.video!.fps).toBeCloseTo(film.video!.fps, 3);
    expect(out.audio[0]).toMatchObject({ codec: 'aac', channels: 2 });
    // "Web optimized": the index (moov) comes before the picture data (mdat).
    const text = bytes.toString('latin1');
    expect(text.indexOf('moov')).toBeGreaterThan(0);
    expect(text.indexOf('moov')).toBeLessThan(text.indexOf('mdat'));
    // Letters change pixels a lot at the bottom while a line is on screen; at the top only compression noise.
    const w = 640, h = 268;
    const a = frame('wide.mkv', 1.5, w, h), b = frame('wide.mp4', 1.5, w, h);
    const changed = (y0: number, y1: number) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) if (Math.abs(a[y * w + x] - b[y * w + x]) > 80) n++; return n; };
    expect(changed(Math.floor(h * 0.7), h)).toBeGreaterThan(300);
    expect(changed(0, Math.floor(h * 0.4))).toBeLessThan(30);
  });

  it('copies an H.264 picture and AAC sound when there is nothing to draw', () => {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=2', '-f', 'lavfi', '-i', 'sine=d=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', 'plain.mkv']);
    const { out } = burn('plain.mkv', 'plain.mp4', null);
    expect(out.video).toMatchObject({ codec: 'h264', width: 320, height: 180 });
    expect(out.audio[0]).toMatchObject({ codec: 'aac' });
  });

  it('keeps two sound tracks with their languages, the chosen main one first and default', () => {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=2', '-f', 'lavfi', '-i', 'sine=f=300:d=2', '-f', 'lavfi', '-i', 'sine=f=600:d=2',
      '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'ac3',
      '-metadata:s:a:0', 'language=rus', '-metadata:s:a:0', 'title=Дубляж', '-metadata:s:a:1', 'language=eng', 'two.mkv']);
    burn('two.mkv', 'two.mp4', null, { audio: [1, 0] });
    const streams = (JSON.parse(probeJson('two.mp4')) as { streams: Array<{ codec_type: string; disposition: { default: number }; tags?: Record<string, string> }> })
      .streams.filter((s) => s.codec_type === 'audio');
    expect(streams.map((s) => [s.tags?.language, s.disposition.default])).toEqual([['eng', 1], ['rus', 0]]);
    expect(streams[1].tags?.handler_name).toBe('Дубляж');
  });

  it('turns HDR into ordinary colours and HEVC 10-bit into 8-bit H.264', () => {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x136:r=24:d=1', '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le',
      '-x265-params', 'log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc', 'hdr.mkv']);
    const { film, out } = burn('hdr.mkv', 'hdr.mp4', [row(0, 1, 'HDR')]);
    expect(film.video).toMatchObject({ codec: 'hevc', hdr: 'pq', bitDepth: 10 });
    expect(out.video).toMatchObject({ codec: 'h264', hdr: null, bitDepth: 8, webReady: true });
  });

  it('hits a file size in two passes on the processor', () => {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=8,noise=alls=12:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv420p', 'sized.mkv']);
    const target = 700_000;
    const { bytes, passes } = burn('sized.mkv', 'sized.mp4', [row(1, 6, 'Размер')], { compression: { ...DEFAULT_COMPRESSION, targetSize: target } });
    expect(passes).toBe(2);
    expect(Math.abs(bytes.length / target - 1)).toBeLessThan(0.1);
  });

  it('writes H.265 marked for Apple players, halves 50 fps', () => {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=50:d=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', 'fifty.mkv']);
    const { out } = burn('fifty.mkv', 'fifty.mp4', [row(0, 1, 'H.265')], { compression: { ...DEFAULT_COMPRESSION, codec: 'h265', halfRate: true, speed: 'fast' } });
    expect(out.video).toMatchObject({ codec: 'hevc', width: 320, height: 180 });
    expect(out.video!.fps).toBeCloseTo(25, 3);
    const tag = (JSON.parse(probeJson('fifty.mp4')) as { streams: Array<{ codec_tag_string?: string }> }).streams[0].codec_tag_string;
    expect(tag).toBe('hvc1');
  });

  it('encodes a test piece of a fixed frame count into a raw stream for the size estimate', () => {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', 'piece.mkv']);
    const film = parseProbe(probeJson('piece.mkv'));
    const { before, after } = sampleArgs({ input: 'piece.mkv', film, audio: [], subtitles: true, compression: DEFAULT_COMPRESSION, encoder: 'x264', canTonemap: true }, 30);
    const raw = execFileSync('ffmpeg', ['-v', 'error', ...before, '-ss', '2', '-i', 'piece.mkv', ...after, '-'], { cwd: dir, maxBuffer: 1 << 26 });
    expect(raw.length).toBeGreaterThan(1000);
    // A raw H.264 stream starts with a start code; one picture per frame asked.
    expect([...raw.subarray(0, 4)]).toEqual([0, 0, 0, 1]);
    let pictures = 0;
    for (let i = 0; i + 4 < raw.length; i++) {
      if (raw[i] === 0 && raw[i + 1] === 0 && raw[i + 2] === 1 && [1, 5].includes(raw[i + 3] & 0x1f) && raw[i + 4] & 0x80) pictures++;
    }
    expect(pictures).toBe(30);
  });

  it('deinterlaces a DVD picture and keeps its pixel shape', () => {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=720x576:r=25:d=1', '-vf', 'setsar=64/45,setfield=tff', '-flags', '+ilme+ildct', '-c:v', 'mpeg2video', '-b:v', '4M', 'dvd.mkv']);
    const { film, out } = burn('dvd.mkv', 'dvd.mp4', [row(0, 1, 'DVD')]);
    expect(film.video!.interlaced).toBe(true);
    expect(out.video).toMatchObject({ width: 720, height: 576, interlaced: false });
    expect(out.video!.sar).toBeCloseTo(64 / 45, 3);
  });
});
