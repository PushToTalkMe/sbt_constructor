/**
 * Which local model suits a computer for translating subtitles. The model has to sit in the graphics card's memory
 * to be fast; what does not fit is kept in ordinary memory (Ollama does it by itself) and runs much slower — except
 * "mixture of experts" models (MoE), which use only a small part of themselves per word and stay usable that way.
 *
 * The list is as of December 2026 (Ollama library): Qwen 3.5 (201 languages), Qwen 4 and Gemma 4 (140+ languages).
 * All think before answering by default; SubConstructor turns that off for translation (features/translate/providers.ts).
 * How to add a model: README, "Как добавить модель вручную".
 */

export type ModelId =
  | 'qwen3.5:122b' | 'qwen3.5:27b' | 'gemma4:31b' | 'qwen4:35b-a3b' | 'qwen3.5:35b'
  | 'gemma4:26b' | 'gemma4:12b' | 'qwen3.5:9b' | 'qwen3.5:4b';

export interface ModelSpec {
  /** The exact tag in the Ollama library. */
  id: ModelId;
  /** Download size in Ollama (default 4-bit version), GB. */
  sizeGb: number;
  /** The part of `sizeGb` that never goes to the card (Qwen 4: the n-gram table, looked up in ordinary memory), GB. */
  ramGb?: number;
  /** Memory per 1000 tokens of context, GB, when known from the model's architecture; otherwise estimated by its size. */
  ctxGb?: number;
  moe: boolean;
  family: 'qwen' | 'gemma';
  /** A description of its own (`advisor.family.<about>`) when the family's one does not suit. */
  about?: 'qwen4';
}

/** Best translation first. Qwen 4 has no published translation scores yet, so it stands just above its predecessor. */
export const MODELS: readonly ModelSpec[] = [
  { id: 'qwen3.5:122b', sizeGb: 81, moe: true, family: 'qwen' },
  { id: 'qwen3.5:27b', sizeGb: 17, moe: false, family: 'qwen' },
  { id: 'gemma4:31b', sizeGb: 20, moe: false, family: 'gemma' },
  // ctxGb: only 10 of its 40 layers (and the draft one) keep the context: keys, values and the sparse-attention index.
  { id: 'qwen4:35b-a3b', sizeGb: 37, ramGb: 14.1, ctxGb: 0.03, moe: true, family: 'qwen', about: 'qwen4' },
  { id: 'qwen3.5:35b', sizeGb: 22, moe: true, family: 'qwen' },
  { id: 'gemma4:26b', sizeGb: 19, moe: true, family: 'gemma' },
  { id: 'gemma4:12b', sizeGb: 8, moe: false, family: 'gemma' },
  { id: 'qwen3.5:9b', sizeGb: 6.6, moe: false, family: 'qwen' },
  { id: 'qwen3.5:4b', sizeGb: 3.4, moe: false, family: 'qwen' },
];

export const modelSpec = (id: string) => MODELS.find((m) => m.id === id);

/** Where the model runs: all in the card's memory, partly in ordinary memory, or on the processor only. */
export type Placement = 'gpu' | 'split' | 'cpu';
export type Speed = 'fast' | 'medium' | 'slow';
/** best — the recommendation; other — the best of the other family; better — more exact but slower; cpu — without a card. */
export type Role = 'best' | 'other' | 'better' | 'cpu';

export interface Choice {
  model: ModelId | 'builtin';
  role: Role;
  placement?: Placement;
  speed: Speed;
}

export interface Advice {
  /** Card memory the model may use, GB (for unified memory — the share the system gives to graphics). */
  budgetGb: number;
  best: Choice;
  more: Choice[];
}

/**
 * Card memory a model takes while translating: the file (without the part that stays in ordinary memory), the 8K-token
 * context and the server's own needs — plus `extraTokens` of context beyond 8K (the whole film). Qwen 3.5 and
 * Gemma 4 keep long context compactly, the per-token cost grows with the model; Qwen 4 has its own, lower one (`ctxGb`).
 */
export const memoryNeed = (m: ModelSpec, extraTokens = 0) => {
  const size = m.sizeGb - (m.ramGb ?? 0);
  return size + 0.5 + 0.06 * size + (Math.max(0, extraTokens) / 1000) * (m.ctxGb ?? 0.02 + 0.002 * size);
};

/** Ordinary memory left for a model after the system and the open programs. */
const spareRam = (ramGb: number) => Math.max(0, ramGb - 8);

/** Where a model would run: all in the card's memory, partly in RAM, or nowhere (null). */
export function placementFor(m: ModelSpec, vramGb: number, ramGb: number, extraTokens = 0): Placement | null {
  const need = memoryNeed(m, extraTokens);
  const always = m.ramGb ?? 0;
  if (need <= vramGb && !always) return 'gpu';
  return vramGb >= 3 && Math.max(0, need - vramGb) + always <= spareRam(ramGb) ? 'split' : null;
}

/** Graphics memory a unified-memory machine (Apple M, Ryzen AI Max) gives to a model. */
export const unifiedBudget = (ramGb: number) => Math.round(ramGb * (ramGb >= 64 ? 0.75 : 0.65));

/**
 * The model for this computer: the most exact one that fits into the card's memory — or nearly fits
 * (a dense model may spill 5 %, a MoE model 30 %). `vramGb` 0 means no usable graphics card.
 */
export function advise(vramGb: number, ramGb: number, extraTokens = 0): Advice {
  const placement = (m: ModelSpec) => placementFor(m, vramGb, ramGb, extraTokens);
  const spill = (m: ModelSpec) => Math.max(0, memoryNeed(m, extraTokens) - vramGb) / memoryNeed(m, extraTokens);
  const speedOf = (m: ModelSpec, p: Placement): Speed =>
    p === 'gpu' ? 'fast' : m.moe ? (spill(m) <= 0.3 ? 'fast' : 'medium') : spill(m) <= 0.15 ? 'medium' : 'slow';
  const fits = (m: ModelSpec, dense: number, moe: number) => {
    const p = placement(m);
    return p === 'gpu' || (p === 'split' && spill(m) <= (m.moe ? moe : dense));
  };
  const choice = (m: ModelSpec, role: Role): Choice => { const p = placement(m)!; return { model: m.id, role, placement: p, speed: speedOf(m, p) }; };

  const best = MODELS.find((m) => fits(m, 0.05, 0.3));
  if (!best) {
    // No card to speak of: the built-in translator is fast on the processor; a model only with plenty of memory.
    const more: Choice[] = [];
    if (ramGb >= 32) more.push({ model: 'qwen3.5:35b', role: 'cpu', placement: 'cpu', speed: 'slow' });
    else if (ramGb >= 12) more.push({ model: 'qwen3.5:4b', role: 'cpu', placement: 'cpu', speed: 'slow' });
    return { budgetGb: vramGb, best: { model: 'builtin', role: 'best', speed: 'fast' }, more };
  }
  const rank = MODELS.indexOf(best);
  const more: Choice[] = [];
  // The other family (Gemma — the most natural Russian and European languages; Qwen — the widest range of languages).
  const other = MODELS.find((m) => m.family !== best.family && fits(m, 0.15, 0.3));
  if (other) more.push(choice(other, 'other'));
  // More exact, if ordinary memory takes the rest: MoE models at any share, dense ones up to a quarter.
  const better = MODELS.slice(0, rank).find((m) => placement(m) === 'split' && (m.moe || spill(m) <= 0.25) && m !== other);
  if (better) more.push(choice(better, 'better'));
  return { budgetGb: vramGb, best: choice(best, 'best'), more };
}

/** One line of the guide: a class of computers and what to run on it. */
export interface GuideRow {
  /** Card memory, GB (0 — none); the model column comes from advise() for it. */
  vramGb: number;
  ramGb: number;
  vram: string;
  desktop: string;
  laptop: string;
  ram: string;
}

export const GUIDE: readonly GuideRow[] = [
  { vramGb: 0, ramGb: 16, vram: '—', desktop: 'Intel UHD / Iris Xe / Arc 140V, Radeon 680M–890M', laptop: '', ram: '8–16' },
  { vramGb: 6, ramGb: 16, vram: '4–6', desktop: 'GTX 1650/1660, RTX 2060, RTX 3050, Arc A380', laptop: 'RTX 3050, 3060, 4050', ram: '16' },
  { vramGb: 8, ramGb: 32, vram: '8', desktop: 'RTX 3060 Ti/3070, 4060, 4060 Ti 8, 5060, 5060 Ti 8, RX 6600/7600/9060 XT 8, Arc A750', laptop: 'RTX 4060, 4070, 5060, 5070', ram: '16–32' },
  { vramGb: 12, ramGb: 32, vram: '10–12', desktop: 'RTX 3060 12, 3080, 4070 (Super, Ti), 5070, RX 6700 XT/7700 XT, Arc B570/B580', laptop: 'RTX 4080, 5070 Ti', ram: '16–32' },
  { vramGb: 16, ramGb: 32, vram: '16', desktop: 'RTX 4060 Ti 16, 4070 Ti Super, 4080, 5060 Ti 16, 5070 Ti, 5080, RX 7800 XT/9070/9070 XT, Arc A770', laptop: 'RTX 4090, 5080, 3080 Ti', ram: '16–32' },
  { vramGb: 24, ramGb: 32, vram: '20–24', desktop: 'RTX 3090, 4090, RX 7900 XT/XTX', laptop: 'RTX 5090', ram: '32' },
  { vramGb: 32, ramGb: 64, vram: '32', desktop: 'RTX 5090', laptop: '—', ram: '32–64' },
  // Unified memory: the card's share of 128 GB.
  { vramGb: 96, ramGb: 128, vram: '96+', desktop: 'Mac Studio M Max/Ultra, Ryzen AI Max+ 395', laptop: 'MacBook Pro M Max', ram: '128' },
];
