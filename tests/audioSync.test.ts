import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ac3FrameAt, ac3VoiceEnergy, Ac3Stream } from '../src/core/media/audio/ac3';
import { LevelBuilder, LEVEL_RATE } from '../src/core/media/audio/levels';
import { MpegStream } from '../src/core/media/audio/mp3';
import { COMMON_SCALES, syncToSpeech, type TimedLine } from '../src/core/sync/audioSync';
import { shiftCues } from '../src/core/project';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/** A pseudo-random sequence (the same every run). */
function random(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32);
}

/** Lines of a made-up film: 1–4 s lines with pauses, 40 minutes. */
function filmLines(): TimedLine[] {
  const rnd = random(3);
  const out: TimedLine[] = [];
  for (let t = 20; t < 2400;) {
    const d = 1 + rnd() * 3;
    out.push({ start: t, end: t + d });
    t += d + 0.3 + rnd() * (rnd() < 0.2 ? 15 : 2.5);
  }
  return out;
}

/**
 * The voice band's level of a made-up sound track: syllables (the level jumps every ~150 ms) where the lines are
 * spoken at video time scale × t + offset, over noise and loud "music" stretches that do not jump.
 */
function soundFor(lines: readonly TimedLine[], scale: number, offset: number, duration: number) {
  const rnd = random(11);
  const n = Math.ceil(duration * LEVEL_RATE);
  const level = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const music = Math.floor(i / LEVEL_RATE / 30) % 3 === 0 ? 0.8 : 0;
    level[i] = -3 + music + rnd() * 0.15;
  }
  for (const l of lines) {
    const a = Math.round((scale * l.start + offset) * LEVEL_RATE), b = Math.round((scale * l.end + offset) * LEVEL_RATE);
    for (let i = Math.max(0, a); i < Math.min(n, b); i++) level[i] += Math.floor((i - a) / 7) % 2 === 0 ? 1.2 + rnd() * 0.3 : 0.2;
  }
  return { rate: LEVEL_RATE, level };
}

describe('timing by speech', () => {
  const lines = filmLines();

  it('finds a plain shift', () => {
    const r = syncToSpeech(soundFor(lines, 1, 2.7, 2500), lines)!;
    expect(r.scale).toBeCloseTo(1, 4);
    expect(Math.abs(r.offset - 2.7)).toBeLessThan(0.03);
    expect(r.quality).toBe('good');
  });

  it('finds a different speed (25 ↔ 23.976 fps) and the shift, in both directions', () => {
    for (const [scale, offset] of [[23.976 / 25, -4.1], [25 / 23.976, 1.3]]) {
      const r = syncToSpeech(soundFor(lines, scale, offset, 2600), lines)!;
      expect(Math.abs(r.scale - scale)).toBeLessThan(0.00005);
      // Where it matters: every line lands within 30 ms of its speech.
      for (const l of [lines[5], lines[200], lines.at(-1)!]) expect(Math.abs(r.scale * l.start + r.offset - (scale * l.start + offset))).toBeLessThan(0.03);
      expect(r.points.filter((p) => p.used).length).toBeGreaterThan(10);
    }
  });

  it('finds a small drift between the usual speeds (23.976 ↔ 24)', () => {
    const r = syncToSpeech(soundFor(lines, 1.001, 0.5, 2500), lines)!;
    expect(r.scale).toBeCloseTo(1.001, 4);
    expect(r.offset).toBeCloseTo(0.5, 1);
  });

  it('works on parts of the film (a long film is read in pieces)', () => {
    const sound = soundFor(lines, 23.976 / 25, 3.2, 2500);
    // Only four 5-minute parts were read.
    for (let i = 0; i < sound.level.length; i++) {
      const t = i / LEVEL_RATE;
      if (![300, 900, 1500, 2100].some((c) => Math.abs(t - c) < 150)) sound.level[i] = NaN;
    }
    const r = syncToSpeech(sound, lines)!;
    expect(Math.abs(r.scale - 23.976 / 25)).toBeLessThan(0.0001);
    expect(Math.abs(r.scale * 1000 + r.offset - (23.976 / 25 * 1000 + 3.2))).toBeLessThan(0.08);
  });

  it('says it is not sure when the sound has nothing to do with the lines', () => {
    const other = filmLines().map((l) => ({ start: l.start * 0.73 + 100, end: l.end * 0.73 + 100.5 }));
    const r = syncToSpeech(soundFor(other, 1, 0, 2500), lines, { scales: COMMON_SCALES });
    expect(r?.quality).not.toBe('good');
  });
});

describe('the project moved by the found timing', () => {
  it('times are scale × time + shift', () => {
    const cues = [{ id: 1, start: 100, end: 102, text: 'a' }];
    expect(shiftCues(cues, 3.2, 23.976 / 25)).toEqual([{ id: 1, start: 99.104, end: 101.022, text: 'a' }]);
  });
});

describe('AC-3 without decoding', () => {
  const bytes = fixture('centre-tone.ac3');

  it('finds the frames and their size', () => {
    const f = ac3FrameAt(bytes, 0)!;
    expect(f).toEqual({ sampleRate: 48000, size: 768 });
    expect(bytes.length % f.size).toBe(0);
  });

  it('hears the tone in the centre channel and the silence after it', () => {
    const energies: number[] = [];
    for (let at = 0; at < bytes.length; at += 768) energies.push(ac3VoiceEnergy(bytes, at, ac3FrameAt(bytes, at)!)!);
    expect(energies.every((e) => e !== null)).toBe(true);
    const tone = energies.slice(2, 12), quiet = energies.slice(-8);
    expect(Math.min(...tone)).toBeGreaterThan(Math.max(...quiet) * 1000);
  });

  it('cuts a stream sent in odd pieces into the same frames, with times', () => {
    const times: number[] = [];
    const s = new Ac3Stream((time) => times.push(time));
    s.startAt(10);
    for (let at = 0; at < bytes.length; at += 333) s.push(bytes.subarray(at, at + 333));
    expect(times.length).toBe(bytes.length / 768);
    expect(times[1] - times[0]).toBeCloseTo(0.032, 6);
    expect(times[0]).toBe(10);
  });
});

describe('MPEG audio frames', () => {
  it('cuts an MP3 stream into frames with times', async () => {
    const bytes = fixture('tone.mp3');
    const got: Array<[number, number]> = [];
    const s = new MpegStream((time, frame, info) => { got.push([time, frame.length]); expect(info.sampleRate).toBe(44100); });
    for (let at = 0; at < bytes.length; at += 500) await s.push(bytes.subarray(at, at + 500));
    // 0.5 s at 1152 samples a frame: about 20 frames (plus the encoder's info frame).
    expect(got.length).toBeGreaterThanOrEqual(19);
    expect(got[1][0] - got[0][0]).toBeCloseTo(1152 / 44100, 6);
  });
});

describe('voice-band levels', () => {
  it('a tone in the voice band is louder there than one below it', () => {
    const rate = 16000;
    const tone = (f: number) => Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * f * i) / rate) * 0.5);
    const a = new LevelBuilder(1), b = new LevelBuilder(1);
    a.addPcm(0, tone(1000), rate);
    b.addPcm(0, tone(100), rate);
    const la = a.result().level[25], lb = b.result().level[25];
    expect(la - lb).toBeGreaterThan(1);
  });
});
