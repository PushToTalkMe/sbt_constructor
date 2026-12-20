import { describe, expect, it } from 'vitest';
import { advise, GUIDE, memoryNeed, MODELS, placementFor } from '../src/core/hardware/advice';
import { cleanGpuName, lookupGpu } from '../src/core/hardware/gpus';

describe('graphics cards by name', () => {
  it('reads the names browsers and Windows give', () => {
    expect(cleanGpuName('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002489) Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe('NVIDIA GeForce RTX 3060 Ti');
    expect(cleanGpuName('Intel(R) Arc(TM) B580 Graphics')).toBe('Intel Arc B580 Graphics');
    expect(cleanGpuName('ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)')).toBe('Apple M2 Pro');
  });

  it('knows the memory of desktop and laptop versions', () => {
    const vram = (name: string) => lookupGpu(name).vram;
    expect(vram('NVIDIA GeForce RTX 3060 Ti')).toEqual([8]);
    expect(vram('NVIDIA GeForce RTX 3060')).toEqual([12, 8]);
    expect(vram('NVIDIA GeForce RTX 4090')).toEqual([24]);
    expect(vram('NVIDIA GeForce RTX 4090 Laptop GPU')).toEqual([16]);
    expect(vram('NVIDIA GeForce RTX 5070 Laptop GPU')).toEqual([8]);
    expect(vram('NVIDIA GeForce RTX 5070 Ti Laptop GPU')).toEqual([12]);
    expect(vram('NVIDIA GeForce RTX 4070 Ti SUPER')).toEqual([16]);
    expect(vram('NVIDIA GeForce RTX 4070 SUPER')).toEqual([12]);
    expect(vram('AMD Radeon RX 7900 XTX')).toEqual([24]);
    expect(vram('AMD Radeon RX 7900 XT')).toEqual([20]);
    expect(vram('AMD Radeon RX 9070 XT')).toEqual([16]);
    expect(lookupGpu('NVIDIA GeForce RTX 4060 Laptop GPU').laptop).toBe(true);
  });

  it('tells integrated and shared-memory graphics apart', () => {
    expect(lookupGpu('Intel(R) UHD Graphics 770').kind).toBe('integrated');
    expect(lookupGpu('Intel(R) Iris(R) Xe Graphics').kind).toBe('integrated');
    expect(lookupGpu('AMD Radeon 780M Graphics').kind).toBe('integrated');
    expect(lookupGpu('AMD Radeon(TM) Graphics').kind).toBe('integrated');
    expect(lookupGpu('Apple M3 Max').kind).toBe('unified');
    expect(lookupGpu('AMD Radeon 8060S Graphics').kind).toBe('unified');
    expect(lookupGpu('Intel(R) Arc(TM) A770 Graphics').kind).toBe('discrete');
    expect(lookupGpu('Some Future GPU 9000').vram).toEqual([]);
  });
});

describe('which model fits', () => {
  it('suggests the model of each line of the guide', () => {
    const best = GUIDE.map((g) => advise(g.vramGb, g.ramGb).best.model);
    expect(best).toEqual(['builtin', 'qwen3.5:4b', 'qwen3.5:9b', 'gemma4:12b', 'gemma4:26b', 'qwen3.5:27b', 'qwen3.5:27b', 'qwen3.5:122b']);
  });

  it('on 8 GB keeps the model in graphics memory and offers bigger ones when there is RAM for them', () => {
    const a = advise(8, 32);
    expect(a.best).toEqual({ model: 'qwen3.5:9b', role: 'best', placement: 'gpu', speed: 'fast' });
    expect(a.more.map((c) => `${c.role}:${c.model}:${c.placement}`)).toEqual(['other:gemma4:12b:split', 'better:qwen3.5:35b:split']);
    // 8 GB of RAM is taken by the system itself: nothing that spills out of the card.
    expect(advise(8, 8).more).toEqual([]);
  });

  it('a MoE model may lie partly in RAM; a dense one barely', () => {
    expect(advise(16, 32).best).toMatchObject({ model: 'gemma4:26b', placement: 'split', speed: 'fast' });
    // Without spare RAM the 16 GB card keeps to what fits.
    expect(advise(16, 8).best.model).toBe('gemma4:12b');
  });

  it('without a graphics card: the built-in translator, a model on the processor only with enough memory', () => {
    expect(advise(0, 8).more).toEqual([]);
    expect(advise(0, 16).more.map((c) => c.model)).toEqual(['qwen3.5:4b']);
    expect(advise(0, 32).more).toEqual([{ model: 'qwen3.5:35b', role: 'cpu', placement: 'cpu', speed: 'slow' }]);
  });

  it('counts in the memory for the whole film as context', () => {
    const qwen9 = MODELS.find((m) => m.id === 'qwen3.5:9b')!;
    // An ordinary context: all in an 8 GB card; the film's 32K tokens: a little spills over.
    expect(placementFor(qwen9, 8, 32)).toBe('gpu');
    expect(placementFor(qwen9, 8, 32, 32_768 - 8192)).toBe('split');
    expect(memoryNeed(qwen9, 24_576)).toBeGreaterThan(memoryNeed(qwen9) + 0.5);
    // On 12 GB the film fits next to gemma4:12b.
    expect(advise(12, 32, 24_576).best).toMatchObject({ model: 'gemma4:12b', placement: 'gpu' });
  });

  it('keeps the n-gram table of Qwen 4 in ordinary memory, not on the card', () => {
    const qwen4 = MODELS.find((m) => m.id === 'qwen4:35b-a3b')!;
    // 37 GB to download, but the card needs about as much as for the previous 35B.
    expect(memoryNeed(qwen4)).toBeGreaterThan(24);
    expect(memoryNeed(qwen4)).toBeLessThan(25.5);
    // Even with room on the card the table takes RAM: never "all in graphics memory", and nowhere without the RAM.
    expect(placementFor(qwen4, 32, 64)).toBe('split');
    expect(placementFor(qwen4, 32, 16)).toBeNull();
    // Offered where the table and the spilled part fit; with 32 GB of RAM next to an 8 GB card they do not.
    const better = (vram: number, ram: number) => advise(vram, ram).more.find((c) => c.role === 'better')?.model;
    expect(better(16, 32)).toBe('qwen4:35b-a3b');
    expect(better(8, 64)).toBe('qwen4:35b-a3b');
    expect(better(8, 32)).toBe('qwen3.5:35b');
  });

  it('counts the compact context of Qwen 4: the whole film fits into 16 GB + 32 GB of RAM', () => {
    const qwen4 = MODELS.find((m) => m.id === 'qwen4:35b-a3b')!;
    const film = 32_768 - 8192;
    expect(memoryNeed(qwen4, film) - memoryNeed(qwen4)).toBeCloseTo(0.74, 2);
    expect(placementFor(qwen4, 16, 32, film)).toBe('split');
    // The margin is small: a context twice as long no longer fits.
    expect(placementFor(qwen4, 16, 32, 65_536 - 8192)).toBeNull();
  });

  it('lists models from the most exact one', () => {
    expect(MODELS[0].id).toBe('qwen3.5:122b');
    expect(MODELS[MODELS.length - 1].id).toBe('qwen3.5:4b');
  });
});
