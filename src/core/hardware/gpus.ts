/**
 * Known graphics cards and their memory. The desktop app reads the memory from the system; a browser (and Android)
 * only gives the card's name, so the memory comes from here. Laptop cards often have less memory than the desktop
 * card with the same number (RTX 4090 Laptop: 16 GB, not 24).
 */

export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'apple' | 'other';
/** discrete — its own memory; integrated — borrows a little system memory; unified — shares all of it (Apple, Ryzen AI Max). */
export type GpuKind = 'discrete' | 'integrated' | 'unified';

export interface KnownGpu {
  /** Name without "(R)", "(TM)" and the browser's wrapping. */
  name: string;
  vendor: GpuVendor;
  kind: GpuKind;
  laptop: boolean;
  /** Possible memory sizes, GB (several when the card was sold in versions); empty when unknown. */
  vram: number[];
}

interface Entry {
  re: RegExp;
  desktop?: number[];
  laptop?: number[];
  kind?: GpuKind;
}

const nv = (model: string, desktop: number[] | null, laptop: number[] | null = null): Entry => ({
  // "RTX 4070" must not catch "RTX 4070 Ti": the number is followed by the end or by something that is not a suffix.
  re: new RegExp(`\\b${model.replace(/ /g, '\\s*')}(?!\\s*(?:ti|super|xt|xtx|gre)\\b)`, 'i'),
  ...(desktop ? { desktop } : {}),
  ...(laptop ? { laptop } : {}),
});

/** Most specific names first. */
const ENTRIES: Entry[] = [
  // NVIDIA, RTX 50
  nv('RTX 5090', [32], [24]), nv('RTX 5080', [16], [16]), nv('RTX 5070 Ti', [16], [12]), nv('RTX 5070', [12], [8]),
  nv('RTX 5060 Ti', [8, 16]), nv('RTX 5060', [8], [8]), nv('RTX 5050', [8], [8]),
  // RTX 40
  nv('RTX 4090', [24], [16]), nv('RTX 4080 Super', [16]), nv('RTX 4080', [16], [12]), nv('RTX 4070 Ti Super', [16]),
  nv('RTX 4070 Ti', [12]), nv('RTX 4070 Super', [12]), nv('RTX 4070', [12], [8]), nv('RTX 4060 Ti', [8, 16]),
  nv('RTX 4060', [8], [8]), nv('RTX 4050', null, [6]),
  // RTX 30
  nv('RTX 3090 Ti', [24]), nv('RTX 3090', [24]), nv('RTX 3080 Ti', [12], [16]), nv('RTX 3080', [10, 12], [8, 16]),
  nv('RTX 3070 Ti', [8], [8]), nv('RTX 3070', [8], [8]), nv('RTX 3060 Ti', [8]), nv('RTX 3060', [12, 8], [6]),
  nv('RTX 3050 Ti', null, [4]), nv('RTX 3050', [8, 6], [4, 6]),
  // RTX 20, GTX 16/10
  nv('RTX 2080 Ti', [11]), nv('RTX 2080 Super', [8], [8]), nv('RTX 2080', [8], [8]), nv('RTX 2070 Super', [8], [8]),
  nv('RTX 2070', [8], [8]), nv('RTX 2060 Super', [8]), nv('RTX 2060', [6, 12], [6]),
  nv('GTX 1660 Ti', [6], [6]), nv('GTX 1660 Super', [6]), nv('GTX 1660', [6]), nv('GTX 1650', [4], [4]),
  nv('GTX 1080 Ti', [11]), nv('GTX 1080', [8], [8]), nv('GTX 1070 Ti', [8]), nv('GTX 1070', [8], [8]), nv('GTX 1060', [6, 3], [6]),
  // NVIDIA workstation
  { re: /RTX PRO 6000/i, desktop: [96] }, { re: /RTX 6000 Ada|RTX A6000/i, desktop: [48] }, { re: /RTX 5000 Ada/i, desktop: [32] },
  { re: /RTX 4500 Ada/i, desktop: [24] }, { re: /RTX 4000 Ada/i, desktop: [20] }, { re: /RTX A5000/i, desktop: [24] },
  { re: /RTX A4000/i, desktop: [16] }, { re: /RTX 2000 Ada/i, desktop: [16] },

  // AMD
  nv('RX 9070 XT', [16]), nv('RX 9070', [16]), nv('RX 9060 XT', [8, 16]), nv('RX 9060', [8]),
  nv('RX 7900 XTX', [24]), nv('RX 7900 XT', [20]), nv('RX 7900 GRE', [16]), nv('RX 7800 XT', [16]), nv('RX 7700 XT', [12]),
  nv('RX 7600 XT', [16]), { re: /RX 7600M XT/i, laptop: [8] }, { re: /RX 7700S|RX 7600S|RX 7600M/i, laptop: [8] }, nv('RX 7600', [8]),
  nv('RX 6950 XT', [16]), nv('RX 6900 XT', [16]), nv('RX 6800 XT', [16]), { re: /RX 6800M|RX 6850M/i, laptop: [12] }, nv('RX 6800', [16]),
  nv('RX 6750 XT', [12]), nv('RX 6700 XT', [12]), { re: /RX 6700M/i, laptop: [10] }, nv('RX 6700', [10]),
  nv('RX 6650 XT', [8]), nv('RX 6600 XT', [8]), { re: /RX 6600M/i, laptop: [8] }, nv('RX 6600', [8]), nv('RX 6500 XT', [4]),
  { re: /Radeon 8060S|Radeon 8050S|Ryzen AI Max/i, kind: 'unified' },
  { re: /Radeon(?: \w+)? \d{3}M\b|Radeon Vega|Radeon Graphics|AMD Radeon\(?TM\)? Graphics/i, kind: 'integrated' },

  // Intel
  { re: /Arc\s*B580/i, desktop: [12] }, { re: /Arc\s*B570/i, desktop: [10] }, { re: /Arc\s*A770M/i, laptop: [16] },
  { re: /Arc\s*A770/i, desktop: [16, 8] }, { re: /Arc\s*A750/i, desktop: [8] }, { re: /Arc\s*A730M/i, laptop: [12] },
  { re: /Arc\s*A580/i, desktop: [8] }, { re: /Arc\s*A550M/i, laptop: [8] }, { re: /Arc\s*A380/i, desktop: [6] },
  { re: /Arc\s*A370M|Arc\s*A310/i, desktop: [4], laptop: [4] },
  { re: /Arc\s*(?:\d{3}V|Graphics)|Iris|UHD Graphics|HD Graphics/i, kind: 'integrated' },

  // Apple and phones
  { re: /Apple M\d/i, kind: 'unified' },
  { re: /Adreno|Mali|PowerVR|Xclipse|Immortalis/i, kind: 'integrated' },
];

/** The card's name as people write it: no "(R)"/"(TM)", no "ANGLE (…, Direct3D11 …)" wrapping from a browser. */
export function cleanGpuName(raw: string): string {
  let name = raw.trim();
  const angle = /^ANGLE \((.*)\)$/.exec(name);
  if (angle) {
    const parts = angle[1].split(',').map((p) => p.trim());
    name = parts.length >= 2 ? parts[1] : parts[0];
    name = name.replace(/^ANGLE Metal Renderer:\s*/i, '');
  }
  return name
    .replace(/\((?:R|TM)\)/gi, '')
    .replace(/\s*\(0x[0-9a-f]+\)/gi, '')
    .replace(/\s+(?:Direct3D|D3D|OpenGL|vs_|ps_|Vulkan).*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const vendorOf = (name: string): GpuVendor =>
  /nvidia|geforce|rtx|gtx|quadro/i.test(name) ? 'nvidia'
    : /amd|radeon|ryzen/i.test(name) ? 'amd'
      : /intel|arc|iris|uhd/i.test(name) ? 'intel'
        : /apple/i.test(name) ? 'apple'
          : 'other';

/** What is known about a card by its name; unknown cards come back with no memory sizes. */
export function lookupGpu(raw: string): KnownGpu {
  const name = cleanGpuName(raw);
  const laptop = /laptop|mobile|max-?q|\bnotebook\b/i.test(name);
  const vendor = vendorOf(name);
  for (const e of ENTRIES) {
    if (!e.re.test(name)) continue;
    if (e.kind && e.kind !== 'discrete') return { name, vendor, kind: e.kind, laptop, vram: [] };
    const sizes = (laptop ? e.laptop ?? e.desktop : e.desktop ?? e.laptop) ?? [];
    // An "M"-suffixed AMD card is listed only for laptops.
    return { name, vendor, kind: 'discrete', laptop: laptop || (!e.desktop && !!e.laptop), vram: sizes };
  }
  return { name, vendor, kind: 'discrete', laptop, vram: [] };
}
