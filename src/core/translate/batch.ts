/**
 * Translating many subtitles with a chat model: batches of numbered lines; a batch that comes back
 * broken is halved, single lines that are still missing are asked for one by one.
 * The model call is passed in, so this works the same with any server (and in tests).
 */
import type { GlossaryEntry } from './glossary';
import { glossaryPairs } from './glossary';
import { buildMessages, fromModelText, parseNumbered, type ChatMessage, type ContextLine } from './prompt';

export type ChatFn = (messages: ChatMessage[], signal?: AbortSignal) => Promise<string>;

export interface TranslateTask {
  /** The caller's key for the result. */
  key: string;
  text: string;
  /** Subtitles just before this one. */
  context: ContextLine[];
  /** Subtitles right after it (source text). */
  after?: string[];
}

export interface TranslatedLine {
  key: string;
  text: string;
}

export interface BatchOptions {
  from: string;
  to: string;
  glossary: readonly GlossaryEntry[];
  /** Notes about the film (characters, who says "ты"/"вы" to whom…), added to every request. */
  notes?: string;
  /** The whole film in the source language (filmText), when it is the context. */
  film?: string;
  batchSize?: number;
  maxLine?: number;
  signal?: AbortSignal;
  /** Called after every finished batch with its new lines and the progress. */
  onBatch?: (lines: TranslatedLine[], done: number, total: number) => void;
}

export interface BatchResult {
  lines: TranslatedLine[];
  /** Keys the model never answered for. */
  failed: string[];
}

export async function translateTasks(tasks: readonly TranslateTask[], chat: ChatFn, o: BatchOptions): Promise<BatchResult> {
  const size = Math.max(1, o.batchSize ?? 20);
  const lines: TranslatedLine[] = [];
  const failed: string[] = [];
  const done = new Map<string, string>();

  const ask = async (batch: readonly TranslateTask[]) => {
    o.signal?.throwIfAborted();
    const texts = batch.map((t) => t.text);
    // Earlier lines translated in this run are shown with their translation, so names and tone stay consistent.
    const context = batch[0].context.map((c) => (c.target || !c.key || !done.has(c.key) ? c : { ...c, target: done.get(c.key) }));
    const messages = buildMessages({
      from: o.from, to: o.to, texts, context, after: batch[batch.length - 1].after,
      glossary: glossaryPairs(o.glossary, o.from, o.to, texts), notes: o.notes, film: o.film,
    });
    return parseNumbered(await chat(messages, o.signal), batch.length);
  };

  const translate = async (batch: readonly TranslateTask[]): Promise<Array<string | null>> => {
    const answers = await ask(batch);
    const missing = answers.filter((a) => a === null).length;
    if (!missing || batch.length === 1) return answers;
    if (missing > batch.length / 2 && batch.length > 4) {
      const half = Math.ceil(batch.length / 2);
      return [...await translate(batch.slice(0, half)), ...await translate(batch.slice(half))];
    }
    for (let i = 0; i < batch.length; i++) if (answers[i] === null) answers[i] = (await ask([batch[i]]))[0];
    return answers;
  };

  for (let i = 0; i < tasks.length; i += size) {
    const batch = tasks.slice(i, i + size);
    const answers = await translate(batch);
    const fresh: TranslatedLine[] = [];
    batch.forEach((task, j) => {
      const a = answers[j];
      if (a) {
        const text = fromModelText(a, task.text, o.maxLine);
        fresh.push({ key: task.key, text });
        done.set(task.key, text);
      } else failed.push(task.key);
    });
    lines.push(...fresh);
    o.onBatch?.(fresh, Math.min(i + size, tasks.length), tasks.length);
  }
  return { lines, failed };
}
