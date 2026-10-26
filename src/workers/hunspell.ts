/**
 * Hunspell compiled to WebAssembly (the Emscripten build shipped in hunspell-asm, the binary is embedded in the
 * script). The package's own loader does not survive bundling (its helper libraries resolve to incompatible
 * versions), so the few calls needed are wrapped here: mount the files, create, spell, suggest.
 */
import runtime from 'hunspell-asm/dist/esm/lib/browser/hunspell.js';

interface Asm {
  FS: { mkdir(path: string): void; writeFile(path: string, data: Uint8Array): void };
  cwrap(name: string, ret: string | null, args: string[]): (...args: number[]) => number;
  allocateUTF8(s: string): number;
  UTF8ToString(ptr: number): string;
  getValue(ptr: number, type: string): number;
  _malloc(size: number): number;
  _free(ptr: number): void;
}

export interface Speller {
  spell(word: string): boolean;
  suggest(word: string): string[];
  dispose(): void;
}

let asm: Promise<Asm> | null = null;

function start(): Promise<Asm> {
  const factory = ((runtime as { default?: unknown }).default ?? runtime) as (m: Record<string, unknown>) => Asm;
  return new Promise<Asm>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Hunspell did not start')), 60_000);
    const module: Asm = factory({
      onRuntimeInitialized: () => {
        clearTimeout(timer);
        module.FS.mkdir('/dict');
        // The module has its own `then` that calls back with the module itself: a promise resolved with it would
        // unwrap it forever (the worker hangs at full load). Without it, it is a plain object.
        delete (module as { then?: unknown }).then;
        resolve(module);
      },
      onAbort: (why: unknown) => { clearTimeout(timer); reject(new Error(`Hunspell stopped: ${String(why)}`)); },
      print: () => undefined,
      printErr: () => undefined,
    });
  });
}

/** A speller for one dictionary (both files as bytes). */
export async function createSpeller(name: string, aff: Uint8Array, dic: Uint8Array): Promise<Speller> {
  const m = await (asm ??= start());
  const call = {
    create: m.cwrap('Hunspell_create', 'number', ['number', 'number']),
    destroy: m.cwrap('Hunspell_destroy', null, ['number']),
    spell: m.cwrap('Hunspell_spell', 'number', ['number', 'number']),
    suggest: m.cwrap('Hunspell_suggest', 'number', ['number', 'number', 'number']),
    freeList: m.cwrap('Hunspell_free_list', null, ['number', 'number', 'number']),
  };
  const affPath = `/dict/${name}.aff`, dicPath = `/dict/${name}.dic`;
  m.FS.writeFile(affPath, aff);
  m.FS.writeFile(dicPath, dic);
  const affPtr = m.allocateUTF8(affPath), dicPtr = m.allocateUTF8(dicPath);
  const handle = call.create(affPtr, dicPtr);
  /** A word as C text for one call. */
  const withWord = <T>(word: string, fn: (ptr: number) => T): T => {
    const ptr = m.allocateUTF8(word.normalize());
    try { return fn(ptr); } finally { m._free(ptr); }
  };
  return {
    spell: (word) => withWord(word, (ptr) => call.spell(handle, ptr) !== 0),
    suggest: (word) => withWord(word, (ptr) => {
      const listPtr = m._malloc(4);
      const count = call.suggest(handle, listPtr, ptr);
      const list = m.getValue(listPtr, '*');
      const out = Array.from({ length: Math.max(0, count) }, (_, i) => m.UTF8ToString(m.getValue(list + i * 4, '*')));
      call.freeList(handle, listPtr, count);
      m._free(listPtr);
      return out;
    }),
    dispose: () => { call.destroy(handle); m._free(affPtr); m._free(dicPtr); },
  };
}
