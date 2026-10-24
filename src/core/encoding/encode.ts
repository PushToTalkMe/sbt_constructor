/**
 * Encoding text back to bytes. TextEncoder only knows UTF-8, so single-byte code pages
 * are encoded through a reverse table built from TextDecoder.
 */

const reverseTables = new Map<string, Map<number, number>>();

function reverseTable(label: string): Map<number, number> {
  let table = reverseTables.get(label);
  if (table) return table;
  table = new Map();
  const decoder = new TextDecoder(label);
  for (let b = 0; b < 256; b++) {
    const ch = decoder.decode(new Uint8Array([b]));
    const code = ch.codePointAt(0)!;
    if (ch.length === 1 && code !== 0xfffd && !table.has(code)) table.set(code, b);
  }
  reverseTables.set(label, table);
  return table;
}

export interface EncodeResult {
  bytes: Uint8Array;
  /** Characters that do not exist in the target encoding (replaced with "?"). */
  unmappable: number;
}

/** Encodes text. `bom` adds a byte-order mark for UTF-8 (helps players recognise the encoding). */
export function encodeText(text: string, encoding: string, bom = false): EncodeResult {
  const label = encoding.toLowerCase();
  if (label === 'utf-8') {
    const body = new TextEncoder().encode(text);
    if (!bom) return { bytes: body, unmappable: 0 };
    const out = new Uint8Array(body.length + 3);
    out.set([0xef, 0xbb, 0xbf]);
    out.set(body, 3);
    return { bytes: out, unmappable: 0 };
  }
  if (label === 'utf-16le' || label === 'utf-16be') {
    const le = label === 'utf-16le';
    const out = new Uint8Array(2 + text.length * 2);
    out.set(le ? [0xff, 0xfe] : [0xfe, 0xff]);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      out[2 + i * 2] = le ? c & 0xff : c >> 8;
      out[3 + i * 2] = le ? c >> 8 : c & 0xff;
    }
    return { bytes: out, unmappable: 0 };
  }
  const table = reverseTable(label);
  const out: number[] = [];
  let unmappable = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const b = code < 0x80 ? code : table.get(code);
    if (b !== undefined) { out.push(b); continue; }
    // Direction controls: old code pages only have the LRM/RLM marks (Windows-1255/1256), elsewhere they are dropped.
    if (BIDI_CONTROL_RE.test(ch)) {
      const mark = table.get(LTR_CONTROLS.has(ch) ? 0x200e : 0x200f);
      if (mark !== undefined) out.push(mark);
      continue;
    }
    // Not in this code page: try an equivalent character before giving up.
    const fallback = FALLBACKS[ch];
    const bytes = fallback ? Array.from(fallback, (c) => (c.codePointAt(0)! < 0x80 ? c.codePointAt(0)! : table.get(c.codePointAt(0)!))) : [];
    if (fallback && bytes.every((x) => x !== undefined)) out.push(...(bytes as number[]));
    else { unmappable++; out.push(0x3f); }
  }
  return { bytes: Uint8Array.from(out), unmappable };
}

const BIDI_CONTROL_RE = /[‎‏‪-‮⁦-⁩]/;
/** Left-to-right controls become LRM; the rest (right-to-left ones and the closing PDF/PDI around RTL text) become RLM. */
const LTR_CONTROLS = new Set(['‎', '‪', '‭', '⁦']);

/** Equivalent characters for code pages that lack the original (Persian letters in Windows-1256, typography). */
const FALLBACKS: Record<string, string> = {
  'ی': 'ي', // Persian yeh ی → Arabic yeh ي
  'ک': 'ك', // Persian keheh ک → Arabic kaf ك
  'ى': 'ي', // alef maksura ى → yeh
  'ۀ': 'ه', // heh with yeh above ۀ → heh
  '‌': '',       // zero-width non-joiner (Persian half-space)
  '…': '...',
  '–': '-',
  '—': '-',
  '«': '"',
  '»': '"',
  '“': '"',
  '”': '"',
  '„': '"',
  '‘': "'",
  '’': "'",
  ' ': ' ',
};
