/**
 * Meaning check by a language model: every row of the film with all its languages at once (and the rows before it
 * for context). For each language other than the reference the model says whether the line means the same as the
 * reference line here — and when it does not (or the line is missing), gives the corrected line.
 */
import { englishName, fromModelText, stablePart, toModelText, type ChatMessage } from './prompt';

/** Text of a language in the second half of a cut row whose line is still on screen from the first half. */
export const CONTINUES = '↑';

export interface ReviewRow {
  /** Caller's key of the row. */
  key: string;
  /** Language code → text in that language ('' when the language has no line here, CONTINUES when it goes on from the row above). */
  texts: Record<string, string>;
  /** Language → most characters its line may have to be read in the row's time (lines that are too long now; the reference too). */
  shorten?: Record<string, number>;
}

export interface ReviewVerdict {
  key: string;
  lang: string;
  /** The corrected (or missing) line; subtitle text with "\n" between lines. */
  fix: string;
  /** Why, in a few words, in the interface language. */
  why: string;
}

export interface ReviewInput {
  reference: string;
  /** Other languages, in the order to show them. */
  langs: readonly string[];
  rows: readonly ReviewRow[];
  /** Rows just before, for context (same shape, not checked). */
  context: readonly ReviewRow[];
  /** Rows right after, for context. */
  after?: readonly ReviewRow[];
  glossary: ReadonlyArray<readonly [string, string]>;
  /** Notes about the film (characters, who says "ты"/"вы" to whom…). */
  notes?: string;
  /** The whole film in the reference language (filmText), when it is the context. */
  film?: string;
  /** Language for the short reasons. */
  explainIn: string;
  /** Longest line (characters) per checked language and the number of lines a subtitle may have. */
  limits?: { line: Record<string, number>; lines: number };
}

const line = (texts: Record<string, string>, langs: readonly string[]) =>
  langs.map((l) => `${l}: ${texts[l] === CONTINUES ? CONTINUES : texts[l]?.trim() ? toModelText(texts[l]) : '—'}`).join(' | ');
const shortenMark = (r: ReviewRow) => (r.shorten && Object.keys(r.shorten).length
  ? ` {shorten ${Object.entries(r.shorten).map(([l, n]) => `${l} ≤ ${n}`).join(', ')}}`
  : '');

export function buildReviewMessages(p: ReviewInput): ChatMessage[] {
  const ref = englishName(p.reference);
  const all = [p.reference, ...p.langs];
  const example = Object.fromEntries(p.langs.map((l, i) => [l, i === 0 ? { fix: '…', why: '…' } : 'ok']));
  const rules = [
    `You are a subtitle editor checking a film's subtitles in several languages that are shown together.`,
    `The reference is ${ref} (${p.reference}). Each numbered row holds the lines shown at the same moment, one per language; "—" means the language has no line there.`,
    `For every row and every language other than ${p.reference}, decide whether that line conveys the same meaning as the ${p.reference} line in this context.`,
    'Subtitles may shorten or rephrase: that is fine. It is wrong when the meaning differs, the line belongs to another moment, a part is missing, or the translation is bad.',
    'For every wrong or missing line give "fix": the correct line in that language, faithful to the reference line and the context, natural and as short as a subtitle; "<br>" between its two lines when it needs two. Keep <i> tags and speaker dashes "-".',
    `Give "why": a few words in ${englishName(p.explainIn)} saying what was wrong.`,
    `Answer only with JSON: {"rows":[{"n":1,${JSON.stringify(example).slice(1, -1)}}, …]} — one entry per row, "ok" for lines that are fine.`,
  ];
  if (p.limits) {
    const sizes = p.langs.map((l) => `${l}: ${p.limits!.line[l] ?? 42}`).join(', ');
    rules.push(
      `A subtitle has at most ${p.limits.lines} lines of at most this many characters (${sizes}). Every fix must fit.`,
      'A line that means the same but does not fit is also wrong: give a shorter fix with the same meaning.',
    );
  }
  // Always the same rules, so the beginning of every request of a check is identical (the server keeps it processed).
  rules.push(
    `"${CONTINUES}" means that language's line from the row above is still on screen: answer "ok" for it.`,
    `A row marked {shorten ${p.reference} ≤ 38} has a line too long to read in the time it is shown: give a "fix" for that language`
    + ` of at most that many characters — the same meaning in fewer words (drop fillers, repetitions, names the viewer already knows).`
    + ` This also applies to ${p.reference} when it is marked.`,
    `Where ${p.reference} has no line ("—" or "${CONTINUES}"), only shorten the marked lines and answer "ok" for the rest.`,
    'Use the context to check who speaks (male or female forms) and who is addressed how formally.',
  );
  const user: string[] = [];
  if (p.glossary.length) user.push('Write these names exactly like this:', ...p.glossary.map(([a, b]) => `  ${a} → ${b}`), '');
  if (p.context.length) {
    user.push('Earlier rows, for context only:');
    for (const r of p.context) user.push(line(r.texts, all));
    user.push('');
  }
  if (p.after?.length) {
    user.push('Rows right after, for context only:');
    for (const r of p.after) user.push(line(r.texts, all));
    user.push('');
  }
  user.push('Rows to check:');
  p.rows.forEach((r, i) => user.push(`[${i + 1}]${shortenMark(r)} ${line(r.texts, all)}`));
  return [{ role: 'system', content: stablePart(p.film, rules, p.notes) }, { role: 'user', content: user.join('\n') }];
}

/** The JSON object in a model answer (models like to wrap it in prose or code fences). */
function jsonIn(answer: string): unknown {
  const text = answer.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Corrections from the answer; null when the answer is not usable at all (the caller asks again).
 * Lines marked "ok", unknown rows or languages, and fixes equal to the current text are ignored.
 * Fixes that are still too long are laid out again within the limits.
 */
export function parseReview(answer: string, input: Pick<ReviewInput, 'rows' | 'langs'> & Partial<Pick<ReviewInput, 'reference' | 'limits'>>): ReviewVerdict[] | null {
  const data = jsonIn(answer) as { rows?: unknown } | null;
  const list = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : null;
  if (!list) return null;
  const out: ReviewVerdict[] = [];
  for (const item of list as Array<Record<string, unknown>>) {
    const row = input.rows[Number(item?.n) - 1];
    if (!row) continue;
    // The reference is changed only where it was asked to be shortened; without a reference line only shortening counts.
    const ref = input.reference ? row.texts[input.reference] ?? '' : 'x';
    const langs = !ref.trim() || ref === CONTINUES
      ? Object.keys(row.shorten ?? {}).filter((l) => l !== input.reference)
      : input.reference && row.shorten?.[input.reference] ? [...input.langs, input.reference] : input.langs;
    for (const lang of langs) {
      const v = item[lang];
      if (!v || typeof v !== 'object' || row.texts[lang] === CONTINUES) continue;
      const raw = (v as { fix?: unknown }).fix;
      const source = input.reference ? row.texts[input.reference] ?? '' : '';
      const fix = typeof raw === 'string' && raw.trim() ? fromModelText(raw, source, input.limits?.line[lang] ?? 42) : '';
      const why = typeof (v as { why?: unknown }).why === 'string' ? (v as { why: string }).why.trim() : '';
      if (!fix || fix === (row.texts[lang] ?? '').trim()) continue;
      out.push({ key: row.key, lang, fix, why });
    }
  }
  return out;
}
