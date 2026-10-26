/**
 * Proofreading by the local model: spelling, typos, grammar and punctuation of one language at a time — the reference
 * included. The model only corrects; a "correction" that rewrites the line is not taken.
 */
import { plainText } from '../text/layout';
import { englishName, fromModelText, toModelText, type ChatMessage } from './prompt';

export interface ProofLine {
  /** Row key (to write the fix back). */
  key: string;
  text: string;
  /** Words the dictionary does not know (a hint, not an order). */
  suspects?: readonly string[];
}

export interface ProofInput {
  lang: string;
  lines: readonly ProofLine[];
  /** Names and terms of the film in this language (never "corrected"). */
  names: readonly string[];
  /** Language of the short explanations. */
  explainIn: string;
}

export function buildProofMessages(p: ProofInput): ChatMessage[] {
  const lang = englishName(p.lang);
  // Always the same for one language, so the server keeps it processed between requests.
  const rules = [
    `You proofread film subtitles in ${lang}.`,
    'Fix only real mistakes: misspelled words and typos, wrong or missing letters, wrong word endings and agreement, wrong hyphenation, clearly wrong punctuation.',
    'Do not rephrase. Do not replace correct words with synonyms. Keep slang, colloquial and spoken forms, swearing, names and the style exactly as they are.',
    'Keep <i> tags, "<br>" line breaks and speaker dashes "-".',
    'A line marked {check: word, word} has words a dictionary does not know: correct them only if they are misspelled — names and slang stay.',
    'Answer only with JSON: {"fixes":[{"n":3,"fix":"the whole corrected line","why":"…"}]} — one entry per line that needs a change, nothing for correct lines; {"fixes":[]} when every line is correct.',
    `"why": a few words in ${englishName(p.explainIn)} naming the mistake, e.g. the wrong word and the right one.`,
  ];
  const user: string[] = [];
  if (p.names.length) user.push(`Names and terms of this film: ${p.names.join(', ')}`, '');
  user.push('Lines:');
  p.lines.forEach((l, i) => user.push(`[${i + 1}]${l.suspects?.length ? ` {check: ${l.suspects.join(', ')}}` : ''} ${toModelText(l.text)}`));
  return [{ role: 'system', content: rules.join('\n') }, { role: 'user', content: user.join('\n') }];
}

/** Edit distance between two strings (code points). */
export function editDistance(a: string, b: string): number {
  const x = [...a], y = [...b];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length];
}

/**
 * A correction, not a rewrite: the visible text changes by a few characters (up to a quarter of the line, at least 3).
 */
export function isCorrection(before: string, after: string): boolean {
  const a = plainText(before).replace(/\s+/g, ' ').trim(), b = plainText(after).replace(/\s+/g, ' ').trim();
  if (!b || a === b) return false;
  return editDistance(a, b) <= Math.max(3, Math.round([...a].length * 0.25));
}

export interface ProofFix {
  key: string;
  fix: string;
  why: string;
}

function jsonIn(answer: string): unknown {
  const text = answer.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

/** Fixes from the answer (rewrites and unchanged lines dropped); null when the answer is unusable. */
export function parseProof(answer: string, input: Pick<ProofInput, 'lines'>, maxLine = 42): { fixes: ProofFix[]; rejected: number } | null {
  const data = jsonIn(answer) as { fixes?: unknown } | null;
  const list = Array.isArray(data) ? data : Array.isArray(data?.fixes) ? data.fixes : null;
  if (!list) return null;
  const fixes: ProofFix[] = [];
  let rejected = 0;
  const seen = new Set<number>();
  for (const item of list as Array<Record<string, unknown>>) {
    const n = Number(item?.n) - 1;
    const line = input.lines[n];
    if (!line || seen.has(n) || typeof item.fix !== 'string' || !item.fix.trim()) continue;
    seen.add(n);
    const fix = fromModelText(item.fix, line.text, maxLine);
    if (plainText(fix).replace(/\s+/g, ' ').trim() === plainText(line.text).replace(/\s+/g, ' ').trim()) continue;
    if (!isCorrection(line.text, fix)) { rejected++; continue; }
    fixes.push({ key: line.key, fix, why: typeof item.why === 'string' ? item.why.trim() : '' });
  }
  return { fixes, rejected };
}
