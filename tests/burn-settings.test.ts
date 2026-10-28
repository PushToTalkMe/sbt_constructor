/** Compression settings and the encoder choice of the burn card: what is remembered for next time and what is not. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ToolsStatus } from '../src/platform/videoTools';

const storage = new Map<string, string>();
(globalThis as { localStorage?: Storage }).localStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, String(v)),
  removeItem: (k: string) => void storage.delete(k),
  clear: () => storage.clear(),
  key: () => null,
  get length() { return storage.size; },
};

const burn = await import('../src/features/video/burn');
const { useVideoTools } = await import('../src/features/video/tools');

const status: ToolsStatus = {
  found: true, source: 'system', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', version: '9', subtitles: true, tonemap: true,
  encoders: ['nvenc', 'x264'], hevc: ['x264'], canInstall: true, installDir: '',
};

describe('burn settings', () => {
  beforeAll(() => useVideoTools.setState({ status }));

  it('starts from HandBrake’s defaults', () => {
    expect(burn.useBurn.getState().compression).toEqual({ codec: 'h264', rf: 22, speed: 'medium', audioRate: 160_000, halfRate: false });
  });

  it('prefers a graphics card, then remembers the chosen encoder', () => {
    expect(burn.preferredEncoder(['nvenc', 'x264'])).toBe('nvenc');
    burn.setEncoder('x264');
    expect(storage.get('subconstructor.burnEncoder')).toBe('x264');
    expect(burn.preferredEncoder(['nvenc', 'x264'])).toBe('x264');
    // Remembered, but this device cannot use it: a graphics card again.
    expect(burn.preferredEncoder(['nvenc'])).toBe('nvenc');
    expect(burn.preferredEncoder([])).toBeNull();
  });

  it('switches to an encoder that can write H.265', () => {
    burn.useBurn.setState({ encoder: 'nvenc' });
    burn.setCodec('h265');
    expect(burn.useBurn.getState()).toMatchObject({ encoder: 'x264', compression: { codec: 'h265' } });
    expect(burn.encodersFor('h265')).toEqual(['x264']);
  });

  it('remembers the compression but not a size asked for one film', async () => {
    burn.setCompression({ rf: 25, speed: 'slow', targetSize: 2e9 });
    const saved = JSON.parse(storage.get('subconstructor.burnCompression')!) as Record<string, unknown>;
    expect(saved).toMatchObject({ codec: 'h265', rf: 25, speed: 'slow' });
    expect(saved.targetSize).toBeUndefined();
    vi.resetModules();
    const again = await import('../src/features/video/burn');
    expect(again.useBurn.getState().compression).toEqual({ codec: 'h265', rf: 25, speed: 'slow', audioRate: 160_000, halfRate: false });
  });

  it('ignores remembered values that make no sense', async () => {
    storage.set('subconstructor.burnCompression', JSON.stringify({ codec: 'av1', rf: 99, speed: 'ludicrous', audioRate: 1, halfRate: 'yes' }));
    vi.resetModules();
    const again = await import('../src/features/video/burn');
    expect(again.useBurn.getState().compression).toEqual({ codec: 'h264', rf: 22, speed: 'medium', audioRate: 160_000, halfRate: false });
  });
});
