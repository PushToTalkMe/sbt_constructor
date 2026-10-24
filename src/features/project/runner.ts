/** Promise wrapper around the alignment worker; falls back to the main thread where workers are unavailable. */
import { runAlignment, type RunInput, type RunOutput } from '@core/project';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (o: RunOutput) => void; reject: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (worker || typeof Worker === 'undefined') return worker;
  try {
    worker = new Worker(new URL('../../workers/align.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; output?: RunOutput; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.output) p.resolve(e.data.output); else p.reject(new Error(e.data.error ?? 'alignment failed'));
    };
  } catch {
    worker = null;
  }
  return worker;
}

export function runInBackground(input: RunInput): Promise<RunOutput> {
  const w = getWorker();
  if (!w) return new Promise((resolve) => setTimeout(() => resolve(runAlignment(input)), 0));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, input });
  });
}
