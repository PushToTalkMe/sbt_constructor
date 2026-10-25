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

export interface LlmSettings {
  kind: ProviderKind;
  url: string;
  model: string;
  /** Only some OpenAI-compatible servers want one. */
  apiKey: string;
  /** Subtitles per request: bigger is faster, smaller suits small models. */
  batchSize: number;
}

const KEY = 'subconstructor.llm';
/** Out of the box the built-in translator: it needs no server. */
const DEFAULTS: LlmSettings = { kind: 'builtin', url: '', model: '', apiKey: '', batchSize: 20 };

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
    const { kind, url, model, apiKey, batchSize } = get();
    try { localStorage.setItem(KEY, JSON.stringify({ kind, url, model, apiKey, batchSize })); } catch { /* ignore */ }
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

/**
 * One chat request; returns the answer text. `json` asks Ollama for a JSON answer (other servers differ in how they
 * support it, so there the prompt alone asks for JSON).
 */
export async function chat(s: LlmSettings, messages: ChatMessage[], signal?: AbortSignal, json = false): Promise<string> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (s.kind === 'ollama') {
    const res = await httpFetch(`${base(s.url)}/api/chat`, {
      method: 'POST',
      headers: headers(s),
      body: JSON.stringify({ model: s.model, messages, stream: false, ...(json ? { format: 'json' } : {}), options: { temperature: 0.2, num_ctx: 8192 } }),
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
