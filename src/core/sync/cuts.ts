/**
 * Timing by sound when the video is another cut of the film: scenes added or removed, so the shift changes from
 * place to place. Works on top of the ordinary match, whose speed is kept (a cut changes where, not how fast).
 *  1. Candidates: every stretch of ~24 lines is compared on its own with the whole film's speech (the pattern
 *     "a line is on screen" against "people talk", ±10 minutes around the ordinary shift); each stretch offers its
 *     three best shifts. One stretch alone proves little (some shift always fits a little), so a candidate is a
 *     shift that several stretches offer, or one offered very clearly.
 *  2. Each line is scored at every candidate: does speech begin where the line would appear?
 *  3. The best way through the lines (Viterbi): a line keeps its neighbours' shift unless the evidence for another
 *     outweighs a switching cost; a run of lines may also be "not in this video" (a scene cut out of it).
 *  4. Short runs join a neighbour; where two pieces claim the same moment of the video, the moment where one gives
 *     way to the other is chosen so that the lines kept meet speech best; each piece's shift is refined (20 ms).
 * The lines must be in time order. Times: video = scale × subtitle + offset within each piece.
 */
import type { TimeCut } from '../project';
import { COMMON_SCALES, onsetsOf, peakOf, speechActivity, type SpeechSignal, type SyncQuality, type TimedLine } from './audioSync';

export interface Piece {
  /** First and last line (indices into the lines) of this piece. */
  first: number;
  last: number;
  /** video = scale × subtitle + offset for the lines of this piece. */
  offset: number;
  /** Share of the piece's lines whose start meets the beginning of speech. */
  matched: number;
  /** Lines of the piece with sound under them (the share is of these). */
  heard: number;
}

export interface CutsResult {
  scale: number;
  /** In line order; one piece — the cut is the same. */
  pieces: Piece[];
  /** Runs of lines that have no place in this video (scenes cut out of it), between two pieces. */
  absent: Array<{ first: number; last: number }>;
  quality: SyncQuality;
}

export interface CutsOptions {
  /** Largest change of the shift looked for, seconds (a scene of up to this length). */
  maxShift?: number;
}

/** Frames per second of the stretch comparison. */
const COARSE = 10;
const WINDOW_LINES = 24;
/** Peaks a stretch offers, and how clear each must be (standard deviations above the other shifts). */
const PEAKS = 3;
const PEAK_STRENGTH = 2.5;
/** A shift offered by one stretch only must be this clear. */
const LONE_STRENGTH = 4.5;
const MAX_CANDIDATES = 24;
/**
 * What a line scores at a wrong shift on average (by chance; at its right shift about 3): kept lines must do better
 * to count. Measured on test films with synthesized speech over music.
 */
const CHANCE_SCORE = 0.7;
/**
 * A line that falls where the video has no sound (past its end, or the part not read): no evidence, valued a little
 * above a chance hit — so a far shift is not taken just to land many lines on random speech.
 */
const NO_SOUND_SCORE = CHANCE_SCORE + 0.5;
/** Cost of changing the shift between two lines (in line scores). */
const SWITCH_COST = 14;
/** Fewer lines than this cannot make a piece of their own. */
const MIN_PIECE = 8;
/** A line "meets speech" from this score on. */
const MATCH_SCORE = 2;
/** A piece's lines meet speech at least this often (by chance about one line in five does). */
const MIN_SHARE = 0.28;
const TOL = 0.3;

/** A signal in standard deviations over the frames that were read (NaN elsewhere). */
function standardized(x: Float32Array): Float32Array {
  let sum = 0, sum2 = 0, n = 0;
  for (const v of x) if (!Number.isNaN(v)) { sum += v; sum2 += v * v; n++; }
  const mean = n ? sum / n : 0, sd = Math.sqrt(Math.max(1e-12, (n ? sum2 / n : 0) - mean * mean));
  return Float32Array.from(x, (v) => (Number.isNaN(v) ? NaN : (v - mean) / sd));
}

/** The two signals a line is scored on, both in standard deviations: speech onsets and voice activity. */
interface Evidence {
  onsets: Float32Array;
  activity: Float32Array;
  rate: number;
}

function meanOf(x: Float32Array, from: number, to: number): number {
  let sum = 0, n = 0;
  for (let i = Math.max(0, from); i < Math.min(x.length, to); i++) if (!Number.isNaN(x[i])) { sum += x[i]; n++; }
  return n ? sum / n : NaN;
}

/**
 * How well a line fits speech at this offset: speech begins where it appears (best onset from −40 to +60 ms) and
 * it comes after a pause (activity in the 0.6 s after its start against the 0.5 s before). On real speech the
 * pause tells a line's place better than the onset alone: inside continuous speech every syllable is an onset.
 */
function lineScore(e: Evidence, start: number, scale: number, offset: number): number {
  const m = Math.round((scale * start + offset) * e.rate);
  let onset = -Infinity;
  for (let j = m - 2; j <= m + 3; j++) {
    const v = e.onsets[j];
    if (v !== undefined && !Number.isNaN(v) && v > onset) onset = v;
  }
  if (onset === -Infinity) return NaN;
  const after = meanOf(e.activity, m, m + Math.round(0.6 * e.rate)), before = meanOf(e.activity, m - Math.round(0.6 * e.rate), m - Math.round(0.1 * e.rate));
  const contrast = Number.isNaN(after) || Number.isNaN(before) ? 0 : after - before;
  return Math.max(-3, Math.min(7, Math.min(4, onset) + 2 * contrast));
}

/**
 * Offset (near `around`, within ±`range` s) where the lines' starts meet speech best, at full resolution;
 * `around` itself when none of the lines has sound under it.
 */
function refine(z: Float32Array, rate: number, lines: readonly TimedLine[], idx: readonly number[], scale: number, around: number, range: number): number {
  const heard = idx.filter((i) => { const v = z[Math.round((scale * lines[i].start + around) * rate)]; return v !== undefined && !Number.isNaN(v); });
  if (!heard.length) return around;
  const steps = Math.round(range * rate);
  const corr = new Float64Array(2 * steps + 1);
  for (let k = -steps; k <= steps; k++) {
    let sum = 0;
    for (const i of heard) {
      const m = Math.round((scale * lines[i].start + around) * rate) + k;
      const v = z[m];
      if (v !== undefined && !Number.isNaN(v)) sum += v + 0.5 * ((z[m - 1] || 0) + (z[m + 1] || 0));
    }
    corr[k + steps] = sum;
  }
  const p = peakOf(corr, 0, corr.length - 1);
  return around + (p.at - steps) / rate;
}

/** The `count` highest peaks of `values` (NaN — not counted), at least `apart` positions from each other. */
function topPeaks(values: Float64Array, count: number, apart: number): Array<{ at: number; strength: number }> {
  let sum = 0, sum2 = 0, n = 0;
  for (const v of values) if (!Number.isNaN(v)) { sum += v; sum2 += v * v; n++; }
  // Too few shifts to judge a peak against the rest.
  if (n < 50) return [];
  const mean = sum / n, sd = Math.sqrt(Math.max(1e-12, sum2 / n - mean * mean));
  const order = Array.from(values.keys()).filter((i) => !Number.isNaN(values[i])).sort((a, b) => values[b] - values[a]);
  const out: Array<{ at: number; strength: number }> = [];
  for (const i of order) {
    if (out.length >= count) break;
    if (out.some((p) => Math.abs(p.at - i) < apart)) continue;
    out.push({ at: i, strength: (values[i] - mean) / sd });
  }
  return out;
}

/**
 * The found pieces as the project keeps them: the first piece's speed and shift for everything, then from the first
 * line of each next piece (its place in the reference file) a further amount; a missing scene becomes the range of
 * reference file times whose lines go. `sources` — each line's reference line in the file (null: none).
 */
export function cutsToProject(r: CutsResult, sources: ReadonlyArray<{ start: number; end: number } | null>): { scale: number; offset: number; cuts: TimeCut[] } {
  const o0 = r.pieces[0]?.offset ?? 0;
  const firstIn = (from: number, to: number) => { for (let i = from; i <= to; i++) if (sources[i]) return sources[i]; return null; };
  const lastIn = (from: number, to: number) => { for (let i = to; i >= from; i--) if (sources[i]) return sources[i]; return null; };
  const ms = (x: number) => Math.round(x * 1000) / 1000;
  const cuts: TimeCut[] = [];
  for (let k = 1; k < r.pieces.length; k++) {
    const p = r.pieces[k], prev = r.pieces[k - 1];
    const delta = ms(p.offset - o0);
    const gap = r.absent.find((a) => a.first > prev.last && a.last < p.first);
    const a = gap && firstIn(gap.first, gap.last), b = gap && lastIn(gap.first, gap.last);
    if (a && b) { cuts.push({ from: ms(a.start), delta, dropTo: ms(b.end) }); continue; }
    const s = firstIn(p.first, p.last);
    if (s) cuts.push({ from: ms(s.start), delta });
  }
  return { scale: r.scale, offset: o0, cuts };
}

/**
 * `base` is the ordinary match. Its fine speed comes from one straight line through the whole film — with pieces
 * shifted differently that line tilts, so the plain speed of its rough step (25 ↔ 23.976 and the like) is tried too,
 * and the reading where more lines meet speech wins.
 */
export function findCuts(
  speech: SpeechSignal, lines: readonly TimedLine[], base: { scale: number; offset: number; rough?: { scale: number; offset: number } }, o: CutsOptions = {},
): CutsResult | null {
  if (lines.length < 2 * MIN_PIECE) return null;
  const act = speechActivity(speech);
  const onsets = standardized(onsetsOf(act));
  const ev: Evidence = { onsets, activity: standardized(act), rate: speech.rate };
  const tries = [base, ...(base.rough && Math.abs(base.rough.scale - base.scale) > 1e-5 ? [base.rough] : [])];
  // How many lines meet speech in a reading (lines without sound under them do not count either way).
  const met = (r: CutsResult) => r.pieces.reduce((s, p) => s + p.matched * p.heard, 0);
  let best: CutsResult | null = null;
  for (const b of tries) {
    let r = cutsAt(ev, lines, b.scale, b.offset, o.maxShift ?? 600);
    // A slightly wrong speed shows as a shift drifting inside the pieces: correct it and look again (twice at most).
    for (let round = 0; round < 2; round++) {
      const better = speedFromDrift(onsets, speech.rate, lines, r);
      if (!better || Math.abs(better / r.scale - 1) < 5e-6) break;
      const anchor = lines[r.pieces[0].first].start;
      const again = cutsAt(ev, lines, better, r.pieces[0].offset + (r.scale - better) * anchor, o.maxShift ?? 600);
      // Taken only when more lines meet speech with it.
      if (met(again) <= met(r)) break;
      r = again;
    }
    if (!best || met(r) > met(best)) best = r;
  }
  return best;
}

/**
 * The speed that removes the drift of the shift inside the pieces. Every 20 lines of a piece are matched on their own;
 * one slope common to all pieces (each with its own shift) is fitted through them: the change of shift per second
 * of subtitles is how far the speed is off. A result next to one of the usual speeds (within 0.03 %) is that speed.
 */
function speedFromDrift(z: Float32Array, rate: number, lines: readonly TimedLine[], r: CutsResult): number | null {
  const STEP = 20;
  let sxy = 0, sxx = 0;
  const heard = (i: number, offset: number) => { const v = z[Math.round((r.scale * lines[i].start + offset) * rate)]; return v !== undefined && !Number.isNaN(v); };
  for (const p of r.pieces) {
    const pts: Array<{ t: number; o: number }> = [];
    for (let from = p.first; from + STEP - 1 <= p.last; from += STEP) {
      // Only stretches with sound under them (not lines past the end of a shorter video).
      const idx = Array.from({ length: STEP }, (_, j) => from + j).filter((i) => heard(i, p.offset));
      if (idx.length < STEP / 2) continue;
      pts.push({ t: idx.reduce((s, i) => s + lines[i].start, 0) / idx.length, o: refine(z, rate, lines, idx, r.scale, p.offset, 1) });
    }
    if (pts.length < 2) continue;
    const mt = pts.reduce((s, x) => s + x.t, 0) / pts.length, mo = pts.reduce((s, x) => s + x.o, 0) / pts.length;
    for (const x of pts) { sxy += (x.t - mt) * (x.o - mo); sxx += (x.t - mt) ** 2; }
  }
  if (sxx < 60 * 60) return null;
  const speed = r.scale + sxy / sxx;
  const usual = COMMON_SCALES.find((s) => Math.abs(speed / s - 1) < 3e-4);
  return usual ?? speed;
}

function cutsAt(e: Evidence, lines: readonly TimedLine[], scale: number, center: number, maxShift: number): CutsResult {
  const n = lines.length;
  const z = e.onsets, rate = e.rate;

  // 1. Candidates. "A line could start here" for every 0.1 s of the film: the best line score within it.
  const k = Math.max(1, Math.round(rate / COARSE));
  const coarseRate = rate / k;
  const startsHere = new Float32Array(Math.ceil(e.activity.length / k)).fill(NaN);
  for (let j = 0; j < startsHere.length; j++) {
    let best = -Infinity;
    for (let m = j * k; m < Math.min(e.activity.length, (j + 1) * k); m++) {
      const v = lineScore(e, m / rate, 1, 0);
      if (v > best) best = v;
    }
    if (best > -Infinity) startsHere[j] = best;
  }
  const lag = Math.round(maxShift * coarseRate);
  const offered: Array<{ offset: number; strength: number; window: number; lines: number[] }> = [];
  for (let from = 0, w = 0; from + MIN_PIECE <= n; from += WINDOW_LINES / 2, w++) {
    const idx = Array.from({ length: Math.min(WINDOW_LINES, n - from) }, (_, j) => from + j);
    const at = idx.map((i) => Math.round((scale * lines[i].start + center) * coarseRate));
    // Only shifts that put every line of the stretch where the sound was read count: past the end of the sound a
    // stretch compares with nothing, and one that merely touches the edge would look like a sure match.
    const corr = new Float64Array(2 * lag + 1).fill(NaN);
    for (let l = -lag; l <= lag; l++) {
      let sum = 0, ok = true;
      for (const p of at) {
        const v = startsHere[p + l];
        if (v === undefined || Number.isNaN(v)) { ok = false; break; }
        sum += v;
      }
      if (ok) corr[l + lag] = sum;
    }
    for (const p of topPeaks(corr, PEAKS, Math.round(coarseRate))) {
      if (p.strength >= PEAK_STRENGTH) offered.push({ offset: center + (p.at - lag) / coarseRate, strength: p.strength, window: w, lines: idx });
    }
  }
  // Shifts within 0.5 s are one candidate; it counts when stretches that do not share lines offer it, or one does very clearly.
  offered.sort((a, b) => a.offset - b.offset);
  const groups: Array<{ sum: number; weight: number; windows: Set<number>; best: number; lines: Set<number> }> = [];
  for (const f of offered) {
    const g = groups.at(-1);
    if (g && Math.abs(f.offset - g.sum / g.weight) < 0.5) {
      g.sum += f.offset * f.strength; g.weight += f.strength; g.windows.add(f.window); g.best = Math.max(g.best, f.strength);
      f.lines.forEach((i) => g.lines.add(i));
    } else groups.push({ sum: f.offset * f.strength, weight: f.strength, windows: new Set([f.window]), best: f.strength, lines: new Set(f.lines) });
  }
  const separate = (ws: Set<number>) => { const s = [...ws].sort((a, b) => a - b); return s.some((w, i) => i > 0 && w - s[i - 1] >= 2) || (s.length >= 3); };
  let candidates = groups
    .filter((g) => g.best >= LONE_STRENGTH || separate(g.windows))
    .map((g) => ({ offset: g.sum / g.weight, weight: g.weight, lines: [...g.lines] }))
    .sort((a, b) => b.weight - a.weight).slice(0, MAX_CANDIDATES);
  if (!candidates.some((c) => Math.abs(c.offset - center) < 0.5)) candidates.push({ offset: center, weight: 0, lines: lines.map((_, i) => i) });
  candidates = candidates.map((c) => ({ ...c, offset: refine(z, rate, lines, c.lines, scale, c.offset, 0.6) }));
  const K = candidates.length;

  // 2–3. Line scores and the best way through them. Lines of a scene cut out of the video go with a neighbour here;
  // they are found below, where two pieces claim the same moment of the video.
  const scores = lines.map((l) => candidates.map((c) => lineScore(e, l.start, scale, c.offset)));
  const emit = (i: number, s: number) => (Number.isNaN(scores[i][s]) ? NO_SOUND_SCORE : scores[i][s]);
  let prev = Array.from({ length: K }, (_, s) => emit(0, s));
  const back: Int16Array[] = [new Int16Array(K).fill(-1)];
  for (let i = 1; i < n; i++) {
    let top = -Infinity, arg = 0;
    for (let p = 0; p < K; p++) if (prev[p] > top) { top = prev[p]; arg = p; }
    const cur = new Array<number>(K), from = new Int16Array(K);
    for (let s = 0; s < K; s++) {
      const stay = prev[s], jump = top - SWITCH_COST;
      cur[s] = Math.max(stay, jump) + emit(i, s);
      from[s] = stay >= jump ? s : arg;
    }
    back.push(from);
    prev = cur;
  }
  const path = new Array<number>(n);
  path[n - 1] = prev.indexOf(Math.max(...prev));
  for (let i = n - 1; i > 0; i--) path[i - 1] = back[i][path[i]];

  // 4. Runs: short ones join the neighbour they fit better.
  type Run = { state: number; first: number; last: number };
  const runsOf = (p: number[]): Run[] => {
    const out: Run[] = [];
    p.forEach((s, i) => { const r = out.at(-1); if (r && r.state === s) r.last = i; else out.push({ state: s, first: i, last: i }); });
    return out;
  };
  const fit = (r: Run, s: number) => { let sum = 0; for (let i = r.first; i <= r.last; i++) sum += emit(i, s); return sum; };
  for (let round = 0; round < 10; round++) {
    const runs = runsOf(path);
    let changed = false;
    runs.forEach((r, j) => {
      if (r.last - r.first + 1 >= MIN_PIECE) return;
      const options = [runs[j - 1], runs[j + 1]].filter((x): x is Run => !!x);
      if (!options.length) return;
      const to = options.reduce((a, b) => (fit(r, b.state) > fit(r, a.state) ? b : a)).state;
      for (let i = r.first; i <= r.last; i++) path[i] = to;
      changed = true;
    });
    if (!changed) break;
  }
  // Pieces in line order, each shift refined on its own lines.
  const pieceOf = new Int32Array(n).fill(-1);
  const offsets: number[] = [];
  for (const r of runsOf(path)) {
    const idx = Array.from({ length: r.last - r.first + 1 }, (_, j) => r.first + j);
    offsets.push(refine(z, rate, lines, idx, scale, candidates[r.state].offset, 0.3));
    for (const i of idx) pieceOf[i] = offsets.length - 1;
  }
  // Lines that land where the video has no sound have no place in it (past the end of a shorter video, or a scene
  // cut out of it); which of them really go is decided below.
  let soundFirst = 0, soundLast = e.activity.length - 1;
  while (soundFirst < e.activity.length && Number.isNaN(e.activity[soundFirst])) soundFirst++;
  while (soundLast > soundFirst && Number.isNaN(e.activity[soundLast])) soundLast--;
  const soundFrom = soundFirst / rate - 1, soundTo = soundLast / rate + 1;
  const inSound = (i: number, offset: number) => scale * lines[i].end + offset >= soundFrom && scale * lines[i].start + offset <= soundTo;
  // A piece with only a handful of lines landing where there is sound proves nothing (lines missing from a shorter
  // video put by chance onto the end of its sound): its lines stay with the nearest piece that has sound behind it.
  // The last real piece of a shorter video also has many lines past its end — but plenty of heard ones.
  const supported = offsets.map((off, p) => {
    let total = 0, heard = 0;
    pieceOf.forEach((x, i) => { if (x === p) { total++; if (inSound(i, off)) heard++; } });
    return heard >= MIN_PIECE && (heard >= total * 0.5 || heard >= 4 * MIN_PIECE);
  });
  if (supported.some(Boolean)) {
    for (let i = 0; i < n; i++) {
      const p = pieceOf[i];
      if (p < 0 || supported[p]) continue;
      let to = -1;
      for (let q = p - 1; q >= 0 && to < 0; q--) if (supported[q]) to = q;
      for (let q = p + 1; q < offsets.length && to < 0; q++) if (supported[q]) to = q;
      pieceOf[i] = to;
    }
  }
  for (let i = 0; i < n; i++) if (pieceOf[i] >= 0 && !inSound(i, offsets[pieceOf[i]])) pieceOf[i] = -1;

  // Where one piece meets the next, lines of both may claim the same moment of the video — impossible, so some of them
  // belong to a scene that was cut out (a chance hit gave them a shift). The moment where the first piece gives way to
  // the next is chosen so that the lines kept meet speech best; the rest are missing.
  const video = (i: number, edge: 'start' | 'end') => scale * lines[i][edge] + offsets[pieceOf[i]];
  // What a kept line is worth: its fit above chance (a line landing on someone else's speech is worth about nothing).
  const score = (i: number) => { const v = lineScore(e, lines[i].start, scale, offsets[pieceOf[i]]); return Number.isNaN(v) ? 0 : v - CHANCE_SCORE; };
  // A piece emptied this way brings its neighbours together: checked again until no two pieces overlap.
  for (let pass = 0; pass < offsets.length; pass++) {
    const alive = [...new Set(Array.from(pieceOf).filter((p) => p >= 0))].sort((x, y) => x - y);
    let changed = false;
    for (let j = 0; j + 1 < alive.length; j++) {
      const a = alive[j], b = alive[j + 1];
      const inA: number[] = [], inB: number[] = [];
      pieceOf.forEach((r, i) => { if (r === a) inA.push(i); else if (r === b) inB.push(i); });
      if (!inA.length || !inB.length) continue;
      const aEnd = video(inA.at(-1)!, 'end'), bStart = video(inB[0], 'start');
      if (bStart >= aEnd - TOL) continue;
      const tail = inA.filter((i) => video(i, 'end') > bStart + TOL);
      const head = inB.filter((i) => video(i, 'start') < aEnd - TOL);
      const kept = (t: number) => tail.filter((i) => video(i, 'end') <= t + TOL).reduce((sum, i) => sum + score(i), 0)
        + head.filter((i) => video(i, 'start') >= t - TOL).reduce((sum, i) => sum + score(i), 0);
      const best = [bStart, aEnd, ...tail.map((i) => video(i, 'end')), ...head.map((i) => video(i, 'start'))]
        .reduce((x, y) => (kept(y) > kept(x) ? y : x));
      for (const i of [...tail.filter((i) => video(i, 'end') > best + TOL), ...head.filter((i) => video(i, 'start') < best - TOL)]) { pieceOf[i] = -1; changed = true; }
    }
    if (!changed) break;
  }
  // What is left of a piece must still stand on its own: enough lines, meeting speech more often than chance does
  // (a piece that put lines missing from the video onto other people's speech does not). Otherwise its lines are
  // missing too — and below they stay with a neighbour unless they lie between two pieces where the film jumps back.
  for (let p = 0; p < offsets.length; p++) {
    const idx: number[] = [];
    pieceOf.forEach((x, i) => { if (x === p) idx.push(i); });
    if (!idx.length) continue;
    const heard = idx.map((i) => lineScore(e, lines[i].start, scale, offsets[p])).filter((v) => !Number.isNaN(v));
    const share = heard.length ? heard.filter((v) => v >= MATCH_SCORE).length / heard.length : 0;
    if (idx.length < MIN_PIECE || share < MIN_SHARE) for (const i of idx) pieceOf[i] = -1;
  }

  // Pieces and missing runs; neighbours with the same shift (nothing missing between them) are one piece.
  const pieces: Piece[] = [];
  const absent: CutsResult['absent'] = [];
  for (let i = 0; i < n; i++) {
    const p = pieceOf[i];
    if (p < 0) {
      const a = absent.at(-1);
      if (a && a.last === i - 1) a.last = i; else absent.push({ first: i, last: i });
      continue;
    }
    const last = pieces.at(-1);
    const gap = absent.at(-1) && absent.at(-1)!.first > (last?.last ?? -1);
    if (last && !gap && Math.abs(last.offset - offsets[p]) < 0.15) { last.last = i; continue; }
    pieces.push({ first: i, last: i, offset: offsets[p], matched: 0, heard: 0 });
  }
  // Missing lines are kept only between two pieces where the film jumps back; elsewhere (the very start or end — often
  // just music — or a jump forward) they stay with the piece next to them.
  for (let j = absent.length - 1; j >= 0; j--) {
    const a = absent[j];
    const before = [...pieces].reverse().find((p) => p.last < a.first), after = pieces.find((p) => p.first > a.last);
    if (before && after && after.offset < before.offset - 0.5) continue;
    absent.splice(j, 1);
    if (before && (!after || a.first - before.last <= after.first - a.last)) before.last = Math.max(before.last, a.last);
    else if (after) after.first = Math.min(after.first, a.first);
  }
  // Pieces next to each other with the same shift after all that are one.
  for (let j = pieces.length - 1; j > 0; j--) {
    const a = pieces[j - 1], b = pieces[j];
    if (b.first === a.last + 1 && Math.abs(a.offset - b.offset) < 0.15) { a.last = b.last; pieces.splice(j, 1); }
  }
  for (const p of pieces) {
    let met = 0, read = 0;
    for (let i = p.first; i <= p.last; i++) {
      const v = lineScore(e, lines[i].start, scale, p.offset);
      if (Number.isNaN(v)) continue;
      read++;
      if (v >= MATCH_SCORE) met++;
    }
    p.matched = read ? met / read : 0;
    p.heard = read;
  }
  const worst = pieces.length ? Math.min(...pieces.map((p) => p.matched)) : 0;
  const quality: SyncQuality = worst >= 0.45 ? 'good' : worst >= 0.3 ? 'fair' : 'poor';
  return { scale, pieces, absent, quality };
}
