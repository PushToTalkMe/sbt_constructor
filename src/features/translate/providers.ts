/**
 * Local model servers: Ollama, LM Studio, llama.cpp server or anything OpenAI-compatible.
 * They run on the user's machine or in the local network; nothing is sent to the internet.
 */
import { create } from 'zustand';
import type { ChatMessage } from '@core/translate/prompt';
import { httpFetch, responseError } from '@platform/http';

/** "builtin" = the offline translator inside the app (no server, see features/offlineTranslator). */
export type ProviderKind = 'builtin' | 'ollama' | 'lmstudio' | 'llamacpp' | 'openai';

export interface ProviderInfo {
  kind: ProviderKind;
  name: string;
  defaultUrl: string;
}

export const PROVIDERS: ProviderInfo[] = [
  { kind: 'builtin', name: 'SubConstructor', defaultUrl: '' },
  { kind: 'ollama', name: 'Ollama', defaultUrl: 'http://localhost:11434' },
  { kind: 'lmstudio', name: 'LM Studio', defaultUrl: 'http://localhost:1234' },
  { kind: 'llamacpp', name: 'llama.cpp server', defaultUrl: 'http://localhost:8080' },
  { kind: 'openai', name: 'OpenAI-compatible', defaultUrl: 'http://localhost:8000' },
];

/** How much of the film the model sees: a few lines, a window around the lines, or the whole film. */
export type ContextMode = 'short' | 'wide' | 'film';

/** Subtitles shown before and after the lines being translated (the whole-film mode adds the film itself). */
export const CONTEXT_WINDOW: Readonly<Record<ContextMode, { before: number; after: number }>> = {
  short: { before: 3, after: 0 },
  wide: { before: 30, after: 5 },
  film: { before: 30, after: 5 },
};

export interface LlmSettings {
  kind: ProviderKind;
  url: string;
  model: string;
  /** Only some OpenAI-compatible servers want one. */
  apiKey: string;
  /** Subtitles per request: bigger is faster, smaller suits small models. */
  batchSize: number;
  context: ContextMode;
}

const KEY = 'subconstructor.llm';
/** Out of the box the built-in translator: it needs no server. */
const DEFAULTS: LlmSettings = { kind: 'builtin', url: '', model: '', apiKey: '', batchSize: 20, context: 'wide' };

/** The usual context: rules, notes, 30 lines around and a batch fit well within it. */
export const BASE_CONTEXT = 8192;
/** Context for a job that gives the model the whole film: the film plus room for everything else, in 8K steps. */
export const filmContextSize = (filmTokens: number) => Math.min(262_144, Math.ceil((filmTokens + 7000) / 8192) * 8192);

/**
 * Context size the model is loaded with. One size for every request of a job (and for anything asked meanwhile),
 * because Ollama reloads the model — and forgets the film it has already read — when the size changes.
 */
let contextSize = BASE_CONTEXT;
export const setContextSize = (n: number | null) => { contextSize = Math.max(BASE_CONTEXT, n ?? BASE_CONTEXT); };

function load(): LlmSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<LlmSettings> | null;
    if (saved?.kind && PROVIDERS.some((p) => p.kind === saved.kind)) return { ...DEFAULTS, ...saved };
  } catch { /* ignore */ }
  return DEFAULTS;
}

/** True when translation goes to a model server (not the built-in translator) and one is configured. */
export const usesModelServer = (s: LlmSettings) => s.kind !== 'builtin' && !!s.url.trim() && (!!s.model.trim() || s.kind === 'llamacpp');

interface LlmState extends LlmSettings {
  update(patch: Partial<LlmSettings>): void;
}

/** Model connection settings, kept on this device. */
export const useLlm = create<LlmState>((set, get) => ({
  ...load(),
  update(patch) {
    set(patch);
    const { kind, url, model, apiKey, batchSize, context } = get();
    try { localStorage.setItem(KEY, JSON.stringify({ kind, url, model, apiKey, batchSize, context })); } catch { /* ignore */ }
  },
}));

const base = (url: string) => url.trim().replace(/\/+$/, '');
const openAiBase = (url: string) => base(url).replace(/\/v1$/, '');
const headers = (s: LlmSettings): Record<string, string> => ({
  'Content-Type': 'application/json',
  ...(s.apiKey.trim() ? { Authorization: `Bearer ${s.apiKey.trim()}` } : {}),
});

/** Lists the models a server offers; throws with a readable message when it cannot be reached. */
export async function listModels(s: LlmSettings, signal?: AbortSignal): Promise<string[]> {
  if (s.kind === 'ollama') {
    const res = await httpFetch(`${base(s.url)}/api/tags`, { signal });
    if (!res.ok) throw new Error(await responseError(res));
    const data = (await res.json()) as { models?: Array<{ name: string }> };
    return (data.models ?? []).map((m) => m.name);
  }
  const res = await httpFetch(`${openAiBase(s.url)}/v1/models`, { signal, headers: headers(s) });
  if (!res.ok) throw new Error(await responseError(res));
  const data = (await res.json()) as { data?: Array<{ id: string }> };
  return (data.data ?? []).map((m) => m.id);
}

/** Local models can be slow; one request may take minutes on a weak machine. */
const REQUEST_TIMEOUT = 5 * 60_000;

/** Server + model → how its thinking is switched off: false, a level ("low" for gpt-oss), or nothing to switch. */
const thinkingCache = new Map<string, false | 'low' | null>();

/**
 * New models (Qwen 3.5, Gemma 4, gpt-oss…) think before answering: for translation that only costs time, so it is
 * switched off. Only for models that say they can think (`/api/show` → capabilities), so older ones get no unknown field.
 */
async function thinkOff(s: LlmSettings, signal?: AbortSignal): Promise<false | 'low' | null> {
  const key = `${base(s.url)}|${s.model}`;
  if (thinkingCache.has(key)) return thinkingCache.get(key)!;
  let value: false | 'low' | null = null;
  try {
    const res = await httpFetch(`${base(s.url)}/api/show`, { method: 'POST', headers: headers(s), body: JSON.stringify({ model: s.model }), signal });
    if (res.ok) {
      const data = (await res.json()) as { capabilities?: string[] };
      if (data.capabilities?.includes('thinking')) value = /gpt-oss/i.test(s.model) ? 'low' : false;
    }
  } catch {
    // An older server without /api/show: send nothing extra.
  }
  thinkingCache.set(key, value);
  return value;
}

/** Progress of a model download: share of bytes (null while Ollama only says what it does) and its status line. */
export type PullProgress = (share: number | null, status: string) => void;

/**
 * Downloads a model into Ollama (`/api/pull`), reporting progress as it goes. Several GB: no time limit,
 * stopped only by the signal.
 */
export async function pullModel(url: string, model: string, onProgress: PullProgress, signal?: AbortSignal): Promise<void> {
  const res = await httpFetch(`${base(url)}/api/pull`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal,
  });
  if (!res.ok || !res.body) throw new Error(await responseError(res));
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parts = new Map<string, { total: number; done: number }>();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as { status?: string; digest?: string; total?: number; completed?: number; error?: string };
      if (msg.error) throw new Error(msg.error);
      if (msg.digest && msg.total) parts.set(msg.digest, { total: msg.total, done: msg.completed ?? 0 });
      const all = [...parts.values()];
      const total = all.reduce((n, p) => n + p.total, 0);
      onProgress(total ? all.reduce((n, p) => n + p.done, 0) / total : null, msg.status ?? '');
      if (msg.status === 'success') return;
    }
  }
}

/**
 * One chat request; returns the answer text. `json` asks Ollama for a JSON answer (other servers differ in how they
 * support it, so there the prompt alone asks for JSON).
 */
export async function chat(s: LlmSettings, messages: ChatMessage[], signal?: AbortSignal, json = false): Promise<string> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (s.kind === 'ollama') {
    const think = await thinkOff(s, combined);
    const res = await httpFetch(`${base(s.url)}/api/chat`, {
      method: 'POST',
      headers: headers(s),
      body: JSON.stringify({
        model: s.model, messages, stream: false, ...(json ? { format: 'json' } : {}), ...(think !== null ? { think } : {}),
        options: { temperature: 0.2, num_ctx: contextSize },
      }),
      signal: combined,
    });
    if (!res.ok) throw new Error(await responseError(res));
    const data = (await res.json()) as { message?: { content?: string } };
    return data.message?.content ?? '';
  }
  const res = await httpFetch(`${openAiBase(s.url)}/v1/chat/completions`, {
    method: 'POST',
    headers: headers(s),
    body: JSON.stringify({ model: s.model || undefined, messages, temperature: 0.2, stream: false }),
    signal: combined,
  });
  if (!res.ok) throw new Error(await responseError(res));
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content ?? '';
}
