/**
 * What this device has for a local model. The Windows app asks the system (exact memory sizes, src-tauri/src/hardware.rs);
 * a browser and Android give less — the card's name (WebGL) and a rough amount of memory —
 * so the card's memory comes from the list of known cards (core/hardware/gpus.ts).
 */
import { lookupGpu, type GpuKind, type GpuVendor } from '@core/hardware/gpus';
import { isTauri } from './files';

export interface DeviceGpu {
  name: string;
  vendor: GpuVendor;
  kind: GpuKind;
  laptop: boolean;
  /** The card's own memory, GB; several values when only the name is known and the card came in versions. */
  vram: number[];
  /** The memory was measured by the system, not looked up by name. */
  measured: boolean;
}

export interface DeviceInfo {
  cpu: string | null;
  cores: number | null;
  /** Installed memory, GB. */
  ramGb: number | null;
  /** The browser reports at most 8 GB and rounds: the real amount may be bigger. */
  ramAtLeast: boolean;
  gpus: DeviceGpu[];
  platform: 'windows' | 'android' | 'other';
  /** The device is a phone or tablet: models are not run on it. */
  mobile: boolean;
}

interface NativeInfo {
  cpu: string | null;
  cores: number;
  ram: number | null;
  gpus: Array<{ name: string; vram: number; shared: number }>;
  os: string;
}

const GB = 1024 ** 3;
/** Size in GB as the card is sold: the system reports a little less (8 GB → 7.84), which is still an 8 GB card. */
const gb = (bytes: number) => {
  const x = bytes / GB;
  return Math.abs(x - Math.round(x)) < 0.35 ? Math.round(x) : Math.round(x * 10) / 10;
};

/** The card's name from WebGL ("ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti …)"), when the browser tells it. */
function webglRenderer(): string | null {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return typeof name === 'string' && name.trim() ? name : null;
  } catch {
    return null;
  }
}

const isMobile = () => /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

function fromName(raw: string): DeviceGpu {
  const known = lookupGpu(raw);
  return { ...known, measured: false };
}

export async function detectDevice(): Promise<DeviceInfo> {
  const mobile = isMobile();
  if (isTauri) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const info = await invoke<NativeInfo>('hardware_info');
      const gpus: DeviceGpu[] = info.gpus.map((g) => {
        const known = lookupGpu(g.name);
        const vram = gb(g.vram);
        // A card with a little memory of its own is integrated graphics, whatever its name.
        const kind: GpuKind = known.kind === 'unified' ? (vram >= 8 ? 'discrete' : 'unified') : vram < 2 ? 'integrated' : known.kind;
        return { ...known, kind, vram: [vram], measured: true };
      });
      // Android: the system does not list cards; WebGL still names the phone's graphics.
      if (!gpus.length) { const name = webglRenderer(); if (name) gpus.push(fromName(name)); }
      return {
        cpu: info.cpu?.replace(/\((?:R|TM)\)/gi, '').replace(/\s{2,}/g, ' ').trim() || null, cores: info.cores || null, ramGb: info.ram ? Math.round(info.ram / GB) : null, ramAtLeast: false, gpus,
        platform: info.os === 'windows' ? 'windows' : info.os === 'android' ? 'android' : 'other', mobile: info.os === 'android' || mobile,
      };
    } catch {
      // An older app without the command: fall through to what the page can see.
    }
  }
  const nav = navigator as Navigator & { deviceMemory?: number };
  const name = webglRenderer();
  return {
    cpu: null,
    cores: navigator.hardwareConcurrency || null,
    ramGb: nav.deviceMemory ?? null,
    ramAtLeast: (nav.deviceMemory ?? 0) >= 8,
    gpus: name ? [fromName(name)] : [],
    platform: /Windows/i.test(navigator.userAgent) ? 'windows' : /Android/i.test(navigator.userAgent) ? 'android' : 'other',
    mobile,
  };
}
