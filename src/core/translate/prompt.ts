/**
 * What a local model is asked and how its answer is read back.
 * Subtitles go in as numbered lines ("[3] text"), "<br>" marks a line break inside one subtitle.
 */
import { isDialogueLine, normalizeTags } from '../formats/tags';
import { BIDI_MARKS_RE, rewrap, visibleLength } from '../text/layout';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** A neighbouring subtitle shown to the model for context, with its translation when there is one. */
export interface ContextLine {
  source: string;
  target?: string;
  /** Task key of this line when it is translated in the same run: its translation is then shown too. */
  key?: string;
}

export interface PromptInput {
  from: string;
  to: string;
  texts: readonly string[];
  /** Subtitles just before the lines to translate. */
  context: readonly ContextLine[];
  /** Subtitles right after them (source only). */
  after?: readonly string[];
  glossary: ReadonlyArray<readonly [string, string]>;
  /** Notes about the film for the translator: who is who, their sex, who says "ты"/"вы" to whom, terms. */
  notes?: string;
  /** All subtitles of the film in the source language, one per line (filmText) — when the whole film is the context. */
  film?: string;
}

/**
 * Rough number of tokens a model reads in this text. Latin script is about four characters per token,
 * Cyrillic, Arabic and others fewer, Chinese/Japanese/Korean about one character each — erring on the high side.
 */
export function estimateTokens(text: string): number {
  let cjk = 0, latin = 0, other = 0;
  for (const ch of text) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ch)) cjk++;
    else if (ch.charCodeAt(0) < 0x250) latin++;
    else other++;
  }
  return Math.ceil(cjk * 1.1 + latin / 3.5 + other / 2.3);
}

/** The film's subtitles as one block for the model: one subtitle per line, in order. */
export const filmText = (texts: readonly string[]) => texts.map(toModelText).filter(Boolean).join('\n');

/**
 * The part of a request that stays the same for a whole job: the film (when it is the context), the instructions
 * and the notes. Put first, so the server can keep it processed between requests instead of reading it again.
 */
export function stablePart(film: string | undefined, rules: readonly string[], notes: string | undefined): string {
  const parts: string[] = [];
  if (film) parts.push('The whole film\'s subtitles, in order, for context only (never translate or repeat them):', film, '', '---', '');
  parts.push(...rules);
  if (notes?.trim()) parts.push('', 'Notes about the film (characters, who is male or female, who speaks to whom informally or formally, terms):', notes.trim());
  return parts.join('\n');
}

/** Language name in English — models follow English instructions best. */
export function englishName(lang: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
}

/** Subtitle text as the model sees it: one line, "<br>" between lines, only <i> tags kept. */
export function toModelText(text: string): string {
  return normalizeTags(text)
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<(?!\/?i>)[^>]*>/gi, '')
    .replace(BIDI_MARKS_RE, '')
    .split('\n').map((l) => l.trim()).filter(Boolean)
    .join(' <br> ');
}

export function buildMessages(p: PromptInput): ChatMessage[] {
  const from = englishName(p.from), to = englishName(p.to);
  const rules = [
    `You translate film subtitles from ${from} into ${to}.`,
    'Rules:',
    '- Every input line starts with a number in square brackets, like [3]. Answer with exactly one line per input line, starting with the same number.',
    '- Never merge, split, skip or reorder lines. No notes, no explanations, no quotes around the text.',
    '- "<br>" is a line break inside one subtitle: keep one at a natural place.',
    '- Keep <i> and </i> around the same words.',
    '- A "-" at the start of a line or after <br> marks a new speaker: keep it.',
    `- Write natural spoken ${to}, short enough to read quickly on screen.`,
    `- Use the context to get right who speaks (male or female forms), who is addressed and how formally.`,
  ];
  // What changes from request to request comes after the stable part.
  const user: string[] = [];
  if (p.glossary.length) user.push('Write these names and terms exactly like this:', ...p.glossary.map(([a, b]) => `  ${a} → ${b}`), '');
  if (p.context.length) {
    user.push('Subtitles just before, for context only (do not translate them):');
    for (const c of p.context) user.push(c.target ? `${toModelText(c.source)}  =>  ${toModelText(c.target)}` : toModelText(c.source));
    user.push('');
  }
  if (p.after?.length) {
    user.push('Subtitles right after, for context only (do not translate them):', ...p.after.map(toModelText), '');
  }
  user.push(`Translate into ${to}:`);
  p.texts.forEach((t, i) => user.push(`[${i + 1}] ${toModelText(t)}`));
  return [{ role: 'system', content: stablePart(p.film, rules, p.notes) }, { role: 'user', content: user.join('\n') }];
}

/**
 * Notes about the film, written by the model while it reads the film part by part: each request gives the notes so
 * far and the next part, and gets back the whole updated notes — so any part fits into an ordinary context.
 */
export function buildNotesMessages(p: { lang: string; notes: string; lines: readonly string[]; from: number; total: number; inLang: string }): ChatMessage[] {
  const rules = [
    `You prepare short notes for the translators of a film's subtitles (the subtitles are in ${englishName(p.lang)}).`,
    'You read the film part by part. Update the notes with what this part shows:',
    '- Characters: name — male or female — who they are; who speaks to whom informally or formally.',
    '- Where and when the story happens; the situation in a sentence or two.',
    '- Recurring terms, names of places, companies, magazines, nicknames, catchphrases.',
    '- Tone: slang, jokes, swearing, how formal the speech is.',
    `Write the notes in ${englishName(p.inLang)}, as short lists, under 300 words in total. Keep what is still true, fix what this part shows to be wrong.`,
    'Answer with the full updated notes only.',
  ];
  const user = [
    'Notes so far:', p.notes.trim() || '(none yet)', '',
    `Subtitles ${p.from + 1}–${p.from + p.lines.length} of ${p.total}:`, ...p.lines.map(toModelText),
  ];
  return [{ role: 'system', content: rules.join('\n') }, { role: 'user', content: user.join('\n') }];
}

/** The notes from a model answer: reasoning and code fences dropped. */
export const notesFromAnswer = (answer: string) =>
  answer.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^```\w*\s*$/gm, '').trim();

/** Asks how names should be written in another language. */
export function buildNamesMessages(from: string, to: string, names: readonly string[]): ChatMessage[] {
  const target = englishName(to);
  return [
    {
      role: 'system',
      content: [
        `Write names from ${englishName(from)} film subtitles the way they should appear in ${target} subtitles.`,
        'Transliterate names of people; use the usual form for places, brands and titles.',
        'Every input line starts with a number in square brackets. Answer with exactly one line per input line: the same number and the name only.',
      ].join('\n'),
    },
    { role: 'user', content: names.map((n, i) => `[${i + 1}] ${n}`).join('\n') },
  ];
}

/** Reads "[n] text" lines back; null where a line is missing. Tolerates "n." / "n)" numbering and reasoning blocks. */
export function parseNumbered(output: string, count: number): Array<string | null> {
  const clean = output.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^```.*$/gm, '');
  const result: Array<string | null> = Array.from({ length: count }, () => null);
  let current = -1;
  for (const raw of clean.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(?:\[(\d+)\]|(\d+)[.):])\s*(.*)$/.exec(line);
    if (m) {
      const n = Number(m[1] ?? m[2]) - 1;
      current = n >= 0 && n < count && result[n] === null ? n : -1;
      if (current >= 0) result[current] = m[3].trim();
    } else if (current >= 0) {
      // The model broke a subtitle into several lines itself.
      result[current] = result[current] ? `${result[current]} <br> ${line}` : line;
    }
  }
  if (count === 1 && !result[0]) {
    const all = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' <br> ');
    if (all) result[0] = all;
  }
  return result.map((r) => (r && r.trim() ? r.trim() : null));
}

/** Model answer → subtitle text: line breaks back, quotes it added removed, too long lines laid out again. */
export function fromModelText(answer: string, source: string, maxLine = 42): string {
  let text = answer.trim();
  const quoted = /^(["«“„])([\s\S]*)(["»”])$/.exec(text);
  if (quoted && !/^["«“„]/.test(source.trim())) text = quoted[2].trim();
  let lines = text.split(/\s*<br\s*\/?>\s*/i).map((l) => l.trim()).filter(Boolean);
  // Two speakers the model put on one line: "- A - B".
  const sourceLines = source.split('\n');
  if (lines.length === 1 && sourceLines.length > 1 && sourceLines.filter(isDialogueLine).length >= 2) {
    const parts = lines[0].split(/\s+(?=[-–—]\s)/);
    if (parts.length === 2) lines = parts;
  }
  text = lines.join('\n').replace(/<(?!\/?i>)[^>]*>/gi, '');
  if (lines.length > 2 || lines.some((l) => visibleLength(l) > maxLine)) text = rewrap(text, maxLine) ?? text;
  return text;
}
