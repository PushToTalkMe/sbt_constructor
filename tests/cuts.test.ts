import { describe, expect, it } from 'vitest';
import { LEVEL_RATE } from '../src/core/media/audio/levels';
import { syncToSpeech, type TimedLine } from '../src/core/sync/audioSync';
import { cutsToProject, findCuts } from '../src/core/sync/cuts';
import { composeCuts, cutMap, runAlignment, type TimeCut } from '../src/core/project';
import type { Cue, Track } from '../src/core/model/types';

function random(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32);
}

/** Lines of a made-up film: 1–4 s lines with pauses. */
function filmLines(seconds: number, seed = 3): TimedLine[] {
  const rnd = random(seed);
  const out: TimedLine[] = [];
  for (let t = 20; t < seconds;) {
    const d = 1 + rnd() * 3;
    out.push({ start: t, end: t + d });
    t += d + 0.3 + rnd() * (rnd() < 0.2 ? 15 : 2.5);
  }
  return out;
}

/** Voice-band level of a made-up video: syllables where speech is, over noise and "music" that does not jump. */
function sound(speech: Array<[number, number]>, duration: number, seed = 11) {
  const rnd = random(seed);
  const n = Math.ceil(duration * LEVEL_RATE);
  const level = new Float32Array(n);
  for (let i = 0; i < n; i++) level[i] = -3 + (Math.floor(i / LEVEL_RATE / 30) % 3 === 0 ? 0.8 : 0) + rnd() * 0.15;
  for (const [from, to] of speech) {
    const a = Math.round(from * LEVEL_RATE), b = Math.round(to * LEVEL_RATE);
    for (let i = Math.max(0, a); i < Math.min(n, b); i++) level[i] += Math.floor((i - a) / 7) % 2 === 0 ? 1.2 + rnd() * 0.3 : 0.2;
  }
  return { rate: LEVEL_RATE, level };
}

describe('timing by sound: another cut of the film', () => {
  const lines = filmLines(2400);
  // The video: up to 800 s of the subtitles shifted by +2 s; the scene of 800–860 s is cut out of it (its lines have
  // no speech); later a 45 s scene that the subtitles do not have was added at subtitle time 1600 (speech, no lines).
  const removedFrom = 800, removedTo = 860, addedAt = 1600, added = 45;
  const offsetOf = (t: number) => (t < removedFrom ? 2 : t < addedAt ? 2 - (removedTo - removedFrom) : 2 - (removedTo - removedFrom) + added);
  const present = lines.filter((l) => l.start < removedFrom || l.start >= removedTo);
  const speech: Array<[number, number]> = present.map((l) => [l.start + offsetOf(l.start), l.end + offsetOf(l.start)]);
  // The added scene has people talking too.
  const sceneAt = addedAt + offsetOf(addedAt - 1);
  for (let t = sceneAt + 2; t < sceneAt + added - 3; t += 5) speech.push([t, t + 2.5]);
  const s = sound(speech, 2500);

  it('finds the pieces, their shifts and the lines of the removed scene', () => {
    const base = syncToSpeech(s, lines)!;
    const r = findCuts(s, lines, base)!;
    expect(r.pieces).toHaveLength(3);
    // Every line lands within 80 ms of its speech.
    r.pieces.forEach((p, i) => expect(Math.abs(p.offset - [2, -58, -13][i])).toBeLessThan(0.08));
    // Each piece starts at the right line: the first after the removed scene, the first after the added one.
    expect(lines[r.pieces[1].first].start).toBeGreaterThanOrEqual(removedTo);
    expect(lines[r.pieces[1].first - 1].start).toBeLessThan(removedTo);
    expect(lines[r.pieces[2].first].start).toBeGreaterThanOrEqual(addedAt);
    expect(lines[r.pieces[2].first - 1].start).toBeLessThan(addedAt);
    // The removed scene's lines have no place in the video. One of them may stay at the end of the piece before:
    // it falls into the pause before the next scene, where nothing tells it from a line said over silence.
    const gone = lines.filter((l) => l.start >= removedFrom && l.start < removedTo).length;
    expect(r.absent).toHaveLength(1);
    expect(r.absent[0].last - r.absent[0].first + 1).toBeGreaterThanOrEqual(gone - 1);
    expect(lines[r.absent[0].last].start).toBeLessThan(removedTo);
    expect(r.quality).toBe('good');
    for (const p of r.pieces) expect(p.matched).toBeGreaterThan(0.6);
  });

  it('is not misled by lines past the end of a shorter video', () => {
    // The subtitles go on for 40 more minutes; the video (and its sound) ends at 2500 s.
    const more = [...lines, ...filmLines(2400, 7).map((l) => ({ start: l.start + 2400, end: l.end + 2400 }))];
    const r = findCuts(s, more, syncToSpeech(s, more)!)!;
    expect(r.pieces).toHaveLength(3);
    r.pieces.forEach((p, i) => expect(Math.abs(p.offset - [2, -58, -13][i])).toBeLessThan(0.08));
    expect(r.pieces[2].last).toBe(more.length - 1);
    expect(r.absent).toHaveLength(1);
  });

  it('finds one piece when the cut is the same', () => {
    const plain = sound(lines.map((l) => [l.start + 2.5, l.end + 2.5]), 2500);
    const r = findCuts(plain, lines, syncToSpeech(plain, lines)!)!;
    expect(r.pieces).toHaveLength(1);
    expect(r.absent).toHaveLength(0);
    expect(r.pieces[0].offset).toBeCloseTo(2.5, 1);
  });
});

describe('cuts in a project', () => {
  const cue = (id: number, start: number, text = `line ${id}`): Cue => ({ id, start, end: start + 2, text });
  const track = (id: string, cues: Cue[], origin?: Track['origin']): Track => ({ id, fileName: `${id}.srt`, format: 'srt', lang: id, dir: 'ltr', encoding: 'utf-8', encodingConfidence: 1, cues, ...(origin ? { origin } : {}) });
  const refCues = Array.from({ length: 40 }, (_, i) => cue(i + 1, 10 + i * 5));

  it('moves the lines of each piece and drops a removed scene in every track', () => {
    // From line 11 (60 s) the video is 20 s earlier, lines 11–14 (60–75 s) are not in it; from line 31 (160 s) +5 s.
    const cuts: TimeCut[] = [{ from: 60, delta: -20, dropTo: 77 }, { from: 160, delta: -15 }];
    const ref = track('en', refCues);
    // Another language, timed 0.3 s later in its own file; a translation of the reference with the same times.
    const other = track('ru', refCues.map((c) => ({ ...c, start: c.start + 0.3, end: c.end + 0.3 })));
    const translated = track('fa', refCues, { from: 'en' } as Track['origin']);
    const run = runAlignment({ reference: ref, targets: [other, translated], removed: {}, anchors: {}, resolutions: {}, shift: 1, scale: 1, cuts });
    const rows = run.grid.filter((r) => r.ref);
    const startOf = (id: number) => rows.find((r) => r.ref!.id === id)?.start;
    expect(startOf(10)).toBe(56);            // 55 + 1
    expect(startOf(11)).toBeUndefined();     // cut out
    expect(startOf(14)).toBeUndefined();
    expect(startOf(15)).toBe(61);            // 80 + 1 − 20
    expect(startOf(31)).toBe(146);           // 160 + 1 − 15
    // Every language sits in the same rows: nothing of the cut-out scene is left, nothing unpaired.
    expect(run.grid.filter((r) => !r.ref)).toHaveLength(0);
    for (const r of rows) expect(Object.keys(r.cells).sort()).toEqual(['fa', 'ru']);
  });

  it('turns found pieces into cuts placed by the reference file', () => {
    const r = {
      scale: 1, quality: 'good' as const,
      pieces: [{ first: 0, last: 9, offset: 2, matched: 1, heard: 10 }, { first: 13, last: 20, offset: -58, matched: 1, heard: 8 }, { first: 21, last: 30, offset: -13, matched: 1, heard: 10 }],
      absent: [{ first: 10, last: 12 }],
    };
    // Lines 10–12 are of the removed scene; line 21 has no reference line (a line of another language only).
    const sources = Array.from({ length: 31 }, (_, i) => (i === 21 ? null : { start: 100 + i * 5, end: 102 + i * 5 }));
    expect(cutsToProject(r, sources)).toEqual({
      scale: 1, offset: 2,
      cuts: [{ from: 150, delta: -60, dropTo: 162 }, { from: 210, delta: -15 }],
    });
  });

  it('adds new cuts to present ones after the timeline was retimed', () => {
    const present: TimeCut[] = [{ from: 100, delta: 5 }];
    expect(composeCuts(present, 2, [{ from: 50, delta: 1 }, { from: 200, delta: -3, dropTo: 210 }])).toEqual([
      { from: 50, delta: 1 }, { from: 100, delta: 11 }, { from: 200, delta: 7, dropTo: 210 },
    ]);
  });

  it('places a cut halfway into the pause before its first line', () => {
    const map = cutMap([{ from: 60, delta: 3 }], refCues, 0, 1);
    expect(map.deltaAt(59)).toBe(0);       // line 10 ends at 57: the cut begins at 59.5
    expect(map.deltaAt(59.6)).toBe(3);
  });
});
