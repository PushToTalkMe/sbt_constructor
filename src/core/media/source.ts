/**
 * Random access to a big file without loading it: a film is gigabytes, the parts we need are kilobytes.
 * A browser File, a Tauri file or a test buffer all look the same to the parsers.
 */

export interface ByteSource {
  readonly size: number;
  /** Up to `length` bytes from `offset` (fewer at the end of the file). */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** A File or Blob: slices are read from the disk on demand. */
export const blobSource = (blob: Blob): ByteSource => ({
  size: blob.size,
  read: async (offset, length) => new Uint8Array(await blob.slice(offset, Math.min(blob.size, offset + length)).arrayBuffer()),
});

/** Bytes already in memory (tests, small files). */
export const bytesSource = (bytes: Uint8Array): ByteSource => ({
  size: bytes.length,
  read: async (offset, length) => bytes.subarray(offset, Math.min(bytes.length, offset + length)),
});

/** Read size for sequential scans: big enough that reading is fast, small enough for a phone's memory. */
export const CHUNK = 8 * 1024 * 1024;

/**
 * Sequential reading with a window: `need(at, n)` makes bytes [at, at + n) available as `buf[at - base …]`.
 * Jumps forward reuse what is already loaded; anything before the window is forgotten.
 */
export class Window {
  buf = new Uint8Array(0);
  base = 0;

  constructor(private readonly src: ByteSource, private readonly chunk = CHUNK) {}

  get size() { return this.src.size; }

  /** False when the file ends before `at + n`. */
  async need(at: number, n: number): Promise<boolean> {
    if (at >= this.base && at + n <= this.base + this.buf.length) return true;
    if (at + n > this.src.size) return false;
    const keep = at >= this.base && at < this.base + this.buf.length ? this.buf.subarray(at - this.base) : new Uint8Array(0);
    const want = Math.max(n, this.chunk);
    const more = await this.src.read(at + keep.length, Math.min(want - keep.length, this.src.size - at - keep.length));
    const next = new Uint8Array(keep.length + more.length);
    next.set(keep);
    next.set(more, keep.length);
    this.buf = next;
    this.base = at;
    return at + n <= this.base + this.buf.length;
  }

  /** Bytes [at, at + n): only after a successful `need`. */
  view(at: number, n: number): Uint8Array {
    return this.buf.subarray(at - this.base, at - this.base + n);
  }

  byte(at: number): number {
    return this.buf[at - this.base];
  }
}

export class Cancelled extends Error {
  constructor() { super('cancelled'); this.name = 'Cancelled'; }
}

export const checkSignal = (signal?: AbortSignal) => { if (signal?.aborted) throw new Cancelled(); };
