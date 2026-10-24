/**
 * "Свести всё", part 1 — timing.
 *
 * Moves a target track onto the timeline of a reference track by matching where lines start
 * (the rhythm of speech), without looking at the text:
 *   1. frame-rate ratio and global offset — histogram of start-time differences;
 *   2. jumps — places (usually scene cuts) where the offset changes abruptly;
 *   3. drift — inside each segment the offset is estimated locally from neighbouring lines;
 *   4. anchors — pairs the user marked as "the same line" pull the estimate to themselves.
 */
import type { Cue } from '../model/types';
import { isNonDialogue } from './dialogue';

export interface Anchor {
  targetId: number;
  refId: number;
}

export interface SyncOptions {
  /** Largest global shift searched, seconds. */
  maxShift?: number;
  /** Half-width of the local search around the global offset, seconds. */
  localRange?: number;
  /** Grid step of candidate offsets, seconds. */
  step?: number;
  /** How close two starts must be to count as the same moment, seconds. */
  sigma?: number;
  /** Half-width of the window for the local estimate, seconds. */
  window?: number;
  /** Window on each side when looking for jumps, seconds. */
  jumpWindow?: number;
  /** Smallest change of offset reported as a jump, seconds. */
  minJump?: number;
  anchors?: readonly Anchor[];
}

export interface SyncSegment {
  /** Indices into the target cue array, inclusive. */
  first: number;
  last: number;
  startOffset: number;
  endOffset: number;
}

export interface SyncJump {
  /** Index of the first target cue after the jump. */
  index: number;
  /** Time of the jump on the reference timeline. */
  time: number;
  /** Offset after minus offset before, seconds. */
  delta: number;
}

export interface SyncResult {
  /** Speed ratio (frame-rate conversion); 1 when both tracks run at the same speed. */
  scale: number;
  globalOffset: number;
  /** Per target cue: new time = old time × scale + offset. */
  offsets: number[];
  segments: SyncSegment[];
  jumps: SyncJump[];
  /** Share of dialogue starts within 0.3 s of a reference start: before, with one global shift, after. */
  matchBefore: number;
  matchGlobal: number;
  matchAfter: number;
}

const DEFAULTS = {
  maxShift: 900,
  localRange: 4,
  step: 0.02,
  sigma: 0.2,
  window: 60,
  jumpWindow: 150,
  minJump: 0.5,
};

const FPS_RATIOS = [1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25, 30 / 29.97, 29.97 / 30];

/** Sorted numbers with a fast "distance to the nearest one". */
class SortedTimes {
  readonly values: Float64Array;
  constructor(values: number[]) {
    this.values = Float64Array.from(values).sort();
  }
  nearest(t: number): number {
    const v = this.values;
    let lo = 0, hi = v.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (v[mid] < t) lo = mid + 1; else hi = mid; }
    let best = Infinity;
    if (lo < v.length) best = v[lo] - t;
    if (lo > 0) best = Math.min(best, t - v[lo - 1]);
    return best;
  }
  /** Index of the first value ≥ t. */
  lowerBound(t: number): number {
    const v = this.values;
    let lo = 0, hi = v.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (v[mid] < t) lo = mid + 1; else hi = mid; }
    return lo;
  }
}

function matchRate(starts: number[], ref: SortedTimes, tol = 0.3): number {
  if (!starts.length) return 0;
  let hits = 0;
  for (const s of starts) if (ref.nearest(s) <= tol) hits++;
  return hits / starts.length;
}

/** Frame-rate ratio and global offset from the histogram of start differences. */
function globalShift(targetStarts: number[], ref: SortedTimes, maxShift: number): { scale: number; offset: number } {
  const bin = 0.1;
  const nBins = Math.ceil((2 * maxShift) / bin) + 1;
  let best = { scale: 1, offset: 0, peak: -1 };
  let peakAtOne = 0;
  for (const scale of FPS_RATIOS) {
    const hist = new Float32Array(nBins);
    for (const t of targetStarts) {
      const s = t * scale;
      const from = ref.lowerBound(s - maxShift);
      for (let j = from; j < ref.values.length; j++) {
        const d = ref.values[j] - s;
        if (d > maxShift) break;
        hist[Math.round((d + maxShift) / bin)] += 1;
      }
    }
    // Light smoothing so a peak split across two bins is not lost.
    let peak = -1, at = 0;
    for (let k = 1; k < nBins - 1; k++) {
      const v = hist[k] + 0.5 * (hist[k - 1] + hist[k + 1]);
      if (v > peak) { peak = v; at = k; }
    }
    if (scale === 1) peakAtOne = peak;
    // Another frame rate must be clearly better than "same speed" to be chosen.
    const needed = scale === 1 ? peak : Math.max(best.peak, peakAtOne * 1.25);
    if (peak > needed || (scale === 1 && peak > best.peak)) best = { scale, offset: at * bin - maxShift, peak };
  }
  // Refine the offset with the mean of differences near the peak.
  let sum = 0, n = 0;
  for (const t of targetStarts) {
    const s = t * best.scale;
    const from = ref.lowerBound(s + best.offset - 0.3);
    for (let j = from; j < ref.values.length && ref.values[j] <= s + best.offset + 0.3; j++) { sum += ref.values[j] - s; n++; }
  }
  return { scale: best.scale, offset: n ? sum / n : best.offset };
}

/**
 * Score table: for every target cue and every candidate offset — how well its start lands on a reference start.
 * Stored as running sums over cues, so any window of cues is summed in O(offsets).
 */
class ScoreTable {
  readonly k: number;
  /** prefix[(i) * k + j] = sum of scores of cues 0..i-1 at offset j */
  private readonly prefix: Float64Array;
  constructor(scores: Float32Array[], k: number) {
    this.k = k;
    this.prefix = new Float64Array((scores.length + 1) * k);
    for (let i = 0; i < scores.length; i++) {
      const row = scores[i], base = i * k, next = base + k;
      for (let j = 0; j < k; j++) this.prefix[next + j] = this.prefix[base + j] + row[j];
    }
  }
  /** Sum over cues [a, b) into `out`. */
  sum(a: number, b: number, out: Float64Array): Float64Array {
    const k = this.k, pa = a * k, pb = b * k;
    for (let j = 0; j < k; j++) out[j] = this.prefix[pb + j] - this.prefix[pa + j];
    return out;
  }
}

function argmax(values: Float64Array): number {
  let best = 0;
  for (let j = 1; j < values.length; j++) if (values[j] > values[best]) best = j;
  return best;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
}

export function synchronize(reference: readonly Cue[], target: readonly Cue[], options: SyncOptions = {}): SyncResult {
  const o = { ...DEFAULTS, ...options };
  const refDialogue = reference.filter((c) => !isNonDialogue(c.text));
  const ref = new SortedTimes((refDialogue.length >= 10 ? refDialogue : reference).map((c) => c.start));
  const n = target.length;
  const isDialogue = target.map((c) => !isNonDialogue(c.text));
  const dialogueStarts = target.filter((_, i) => isDialogue[i]).map((c) => c.start);
  const empty: SyncResult = { scale: 1, globalOffset: 0, offsets: target.map(() => 0), segments: [], jumps: [], matchBefore: 0, matchGlobal: 0, matchAfter: 0 };
  if (!n || !ref.values.length) return empty;

  const { scale, offset: global } = globalShift(dialogueStarts.length >= 10 ? dialogueStarts : target.map((c) => c.start), ref, o.maxShift);

  // --- score table over a grid of offsets around the global one
  const k = Math.round((2 * o.localRange) / o.step) + 1;
  const grid = Array.from({ length: k }, (_, j) => global - o.localRange + j * o.step);
  const inv = 1 / (2 * o.sigma * o.sigma);
  const anchorByTarget = new Map((o.anchors ?? []).map((a) => [a.targetId, a.refId]));
  const refById = new Map(reference.map((c) => [c.id, c]));
  const scores: Float32Array[] = target.map((c, i) => {
    const row = new Float32Array(k);
    const anchoredRef = refById.get(anchorByTarget.get(c.id) ?? -1);
    if (anchoredRef) {
      // A user anchor outweighs dozens of ordinary matches around it.
      const want = anchoredRef.start - c.start * scale;
      for (let j = 0; j < k; j++) { const d = grid[j] - want; row[j] = 40 * Math.exp(-(d * d) / (2 * 0.05 * 0.05)); }
      return row;
    }
    if (!isDialogue[i]) return row;
    const s = c.start * scale;
    for (let j = 0; j < k; j++) { const d = ref.nearest(s + grid[j]); row[j] = Math.exp(-d * d * inv); }
    return row;
  });
  const table = new ScoreTable(scores, k);
  const starts = target.map((c) => c.start * scale);
  const startIndex = new SortedTimes(starts);
  const indexAt = (t: number) => {
    // starts are not guaranteed sorted in odd files; fall back to a scan in that case
    return startIndex.lowerBound(t);
  };
  const sorted = starts.every((v, i) => i === 0 || v >= starts[i - 1]);
  const lowerIndex = (t: number, a: number, b: number) => {
    if (sorted) return Math.min(b, Math.max(a, indexAt(t)));
    let i = a; while (i < b && starts[i] < t) i++; return i;
  };

  // --- jumps: split segments greedily where one offset (or a smooth drift) explains the lines clearly worse than two
  const tmpA = new Float64Array(k), tmpB = new Float64Array(k), tmpC = new Float64Array(k);
  const dialogueCount = (a: number, b: number) => { let c = 0; for (let i = a; i < b; i++) if (isDialogue[i]) c++; return c; };
  const gapBefore = (i: number) => starts[i] - target[i - 1].end * scale;
  /** Score of cues [a, b) when the offset drifts linearly from grid[j0] to grid[j1]. */
  const driftScore = (a: number, b: number, j0: number, j1: number) => {
    const t0 = starts[a], span = Math.max(1e-6, starts[b - 1] - t0);
    let sum = 0;
    for (let m = a; m < b; m++) sum += scores[m][Math.round(j0 + ((starts[m] - t0) / span) * (j1 - j0))];
    return sum;
  };
  /** Share of [from, to] covered by reference cues — tells which side of a jump a line belongs to. */
  const refSorted = [...(refDialogue.length >= 10 ? refDialogue : reference)].sort((x, y) => x.start - y.start);
  const refStartsSorted = new SortedTimes(refSorted.map((c) => c.start));
  const coverage = (from: number, to: number) => {
    if (to <= from) return 0;
    let covered = 0;
    for (let j = Math.max(0, refStartsSorted.lowerBound(from) - 3); j < refSorted.length && refSorted[j].start < to; j++) {
      covered += Math.max(0, Math.min(to, refSorted[j].end) - Math.max(from, refSorted[j].start));
    }
    return Math.min(1, covered / (to - from));
  };
  const fit = (m: number, j: number) =>
    scores[m][j] + (isDialogue[m] ? 0.5 * coverage(target[m].start * scale + grid[j], target[m].end * scale + grid[j]) : 0);
  /** Exact place of a jump between offsets jl → jr: the split that lets each side keep its own offset. */
  const refineSplit = (around: number, a: number, b: number, jl: number, jr: number) => {
    const lo = lowerIndex(starts[around] - 40, a + 1, b - 1), hi = lowerIndex(starts[around] + 40, a + 1, b - 1);
    let acc = 0, best = around, bestScore = -Infinity;
    for (let i = lo; i <= hi; i++) {
      if (i > lo) acc += fit(i - 1, jl) - fit(i - 1, jr);
      if (i <= a || i >= b || gapBefore(i) < 0.3) continue;
      const score = acc + 0.02 * Math.min(gapBefore(i), 5); // equal evidence → prefer the longer pause (a cut)
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best;
  };
  type Split = { index: number; gain: number };
  const bestSplit = (a: number, b: number): Split | null => {
    const cands: Array<Split & { la: number; rb: number; jl: number; jr: number }> = [];
    for (let i = a + 1; i < b; i++) {
      if (gapBefore(i) < 0.3) continue; // jumps happen between lines, normally at a pause or a cut
      const la = lowerIndex(starts[i] - o.jumpWindow, a, i), rb = lowerIndex(starts[i] + o.jumpWindow, i, b);
      const nl = dialogueCount(la, i), nr = dialogueCount(i, rb);
      if (nl < 12 || nr < 12) continue;
      const L = table.sum(la, i, tmpA), R = table.sum(i, rb, tmpB);
      const jl = argmax(L), jr = argmax(R);
      if (Math.abs(grid[jr] - grid[jl]) < o.minJump) continue;
      for (let j = 0; j < k; j++) tmpC[j] = L[j] + R[j];
      // How much better two offsets explain this stretch than one, per √lines.
      const gain = (L[jl] + R[jr] - tmpC[argmax(tmpC)]) / Math.sqrt(nl + nr);
      if (gain >= JUMP_GAIN) cands.push({ index: i, gain, la, rb, jl, jr });
    }
    cands.sort((x, y) => y.gain - x.gain);
    const rejected: number[] = [];
    for (const c of cands.slice(0, 60)) {
      if (rejected.some((t) => Math.abs(t - starts[c.index]) < 60)) continue;
      // A smooth drift between the two offsets must not explain the stretch almost as well.
      const two = table.sum(c.la, c.index, tmpA)[c.jl] + table.sum(c.index, c.rb, tmpB)[c.jr];
      const driftGain = (two - driftScore(c.la, c.rb, c.jl, c.jr)) / Math.sqrt(dialogueCount(c.la, c.rb));
      if (driftGain >= DRIFT_GAIN) return { index: refineSplit(c.index, a, b, c.jl, c.jr), gain: c.gain };
      rejected.push(starts[c.index]);
    }
    return null;
  };
  const JUMP_GAIN = 0.55;
  const DRIFT_GAIN = 0.3;
  let bounds = [0, n];
  for (let guard = 0; guard < 40; guard++) {
    let pick: Split | null = null;
    for (let s = 0; s + 1 < bounds.length; s++) {
      const cand = bestSplit(bounds[s], bounds[s + 1]);
      if (cand && cand.gain >= JUMP_GAIN && (!pick || cand.gain > pick.gain)) pick = cand;
    }
    if (!pick || bounds.includes(pick.index)) break;
    bounds = [...bounds, pick.index].sort((x, y) => x - y);
  }

  // --- local estimate inside each segment, then smoothing
  const raw = new Array<number>(n).fill(global);
  const segments: SyncSegment[] = [];
  for (let s = 0; s + 1 < bounds.length; s++) {
    const a = bounds[s], b = bounds[s + 1];
    for (let i = a; i < b; i++) {
      const la = lowerIndex(starts[i] - o.window, a, b), rb = lowerIndex(starts[i] + o.window, a, b);
      const sum = table.sum(la, Math.max(rb, i + 1), tmpA);
      raw[i] = dialogueCount(la, Math.max(rb, i + 1)) >= 3 ? grid[argmax(sum)] : Number.NaN;
    }
    // Fill windows that had too few lines from the segment as a whole.
    const segBest = grid[argmax(table.sum(a, b, tmpB))];
    for (let i = a; i < b; i++) if (Number.isNaN(raw[i])) raw[i] = segBest;
  }
  const offsets = new Array<number>(n);
  for (let s = 0; s + 1 < bounds.length; s++) {
    const a = bounds[s], b = bounds[s + 1];
    const med = raw.slice(a, b).map((_, idx) => median(raw.slice(Math.max(a, a + idx - 7), Math.min(b, a + idx + 8))));
    for (let i = a; i < b; i++) {
      const lo = Math.max(0, i - a - 7), hi = Math.min(b - a, i - a + 8);
      let sum = 0;
      for (let j = lo; j < hi; j++) sum += med[j];
      offsets[i] = sum / (hi - lo);
    }
    // Anchored cues keep their exact offset.
    for (let i = a; i < b; i++) {
      const r = refById.get(anchorByTarget.get(target[i].id) ?? -1);
      if (r) offsets[i] = r.start - target[i].start * scale;
    }
    segments.push({ first: a, last: b - 1, startOffset: offsets[a], endOffset: offsets[b - 1] });
  }
  const jumps: SyncJump[] = bounds.slice(1, -1).map((i) => ({ index: i, time: starts[i] + offsets[i], delta: offsets[i] - offsets[i - 1] }));

  const after = target.map((c, i) => c.start * scale + offsets[i]).filter((_, i) => isDialogue[i]);
  return {
    scale,
    globalOffset: global,
    offsets,
    segments,
    jumps,
    matchBefore: matchRate(dialogueStarts, ref),
    matchGlobal: matchRate(dialogueStarts.map((t) => t * scale + global), ref),
    matchAfter: matchRate(after, ref),
  };
}

/** Target cues moved by a sync result; overlaps created by jumps are trimmed. */
export function applySync(target: readonly Cue[], result: SyncResult): Cue[] {
  const moved = target.map((c, i) => ({ ...c, start: c.start * result.scale + result.offsets[i], end: c.end * result.scale + result.offsets[i] }));
  const order = moved.map((_, i) => i).sort((a, b) => moved[a].start - moved[b].start);
  for (let x = 0; x + 1 < order.length; x++) {
    const cur = moved[order[x]], next = moved[order[x + 1]];
    if (cur.end > next.start) cur.end = Math.max(cur.start + 0.05, next.start - 0.001);
  }
  return order.map((i) => moved[i]);
}
