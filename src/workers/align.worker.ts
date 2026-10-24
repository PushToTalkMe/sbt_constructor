/** Runs "Свести всё" off the main thread so the interface never freezes on long films. */
import { runAlignment, type RunInput } from '../core/project';

// The project is type-checked with the DOM library; describe the worker scope we use.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; input: RunInput }>) => void) | null;
  postMessage(message: unknown): void;
};

scope.onmessage = (event) => {
  const { id, input } = event.data;
  try {
    scope.postMessage({ id, output: runAlignment(input) });
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
