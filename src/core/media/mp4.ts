/**
 * Subtitles inside MP4 / M4V / MOV: 3GPP timed text (tx3g — "mov_text" in ffmpeg, iTunes and HandBrake files),
 * QuickTime text and WebVTT (wvtt). The file is a list of boxes; "moov" describes every track and where each of its
 * samples lies, so only those few kilobytes are read — no pass over the video.
 */
import { orderCues } from '../formats/ass';
import { normalizeTags } from '../formats/tags';
import type { Cue } from '../model/types';
import { checkSignal, type ByteSource } from './source';
import {
  languageCode, MediaError, type AudioBlock, type AudioTrackInfo, type EmbeddedKind, type EmbeddedTrack, type ExtractedTrack, type MediaInfo,
  type TimeRanges, type Unreadable,
} from './types';

interface Box {
  type: string;
  /** Content start and end (after the header). */
  data: number;
  end: number;
}

const fourcc = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
const u16 = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32 = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u64 = (b: Uint8Array, i: number) => u32(b, i) * 2 ** 32 + u32(b, i + 4);
const i64 = (b: Uint8Array, i: number) => { const hi = u32(b, i) | 0; return hi * 2 ** 32 + u32(b, i + 4); };

function* boxes(b: Uint8Array, start: number, end: number): Generator<Box> {
  for (let i = start; i + 8 <= end;) {
    let size = u32(b, i), head = 8;
    const type = fourcc(b, i + 4);
    if (size === 1) { if (i + 16 > end) return; size = u64(b, i + 8); head = 16; } else if (size === 0) size = end - i;
    if (size < head || i + size > end) return;
    yield { type, data: i + head, end: i + size };
    i += size;
  }
}

const child = (b: Uint8Array, box: Box, type: string, skip = 0) => {
  for (const c of boxes(b, box.data + skip, box.end)) if (c.type === type) return c;
  return null;
};
const path = (b: Uint8Array, box: Box | null, ...types: string[]) => {
  let cur = box;
  for (const t of types) { if (!cur) return null; cur = child(b, cur, t); }
  return cur;
};

/** The top-level boxes of the file: headers only, a few small reads. */
async function topBoxes(src: ByteSource): Promise<Array<Box & { start: number }>> {
  const out: Array<Box & { start: number }> = [];
  for (let pos = 0; pos + 8 <= src.size && out.length < 100_000;) {
    const h = await src.read(pos, 16);
    if (h.length < 8) break;
    let size = u32(h, 0), head = 8;
    const type = fourcc(h, 4);
    if (!/^[\x20-\x7e©]{4}$/.test(type)) break;
    if (size === 1) { if (h.length < 16) break; size = u64(h, 8); head = 16; } else if (size === 0) size = src.size - pos;
    if (size < head) break;
    out.push({ type, start: pos, data: pos + head, end: Math.min(src.size, pos + size) });
    pos += size;
  }
  return out;
}

interface Sample {
  offset: number;
  size: number;
  /** Seconds. */
  start: number;
  end: number;
}

export interface Mp4Track extends EmbeddedTrack {
  samples: Sample[];
}

export interface Mp4AudioTrack extends AudioTrackInfo {
  samples: Sample[];
}

export interface Mp4Info extends MediaInfo {
  tracks: Mp4Track[];
  audio: Mp4AudioTrack[];
}

/** "eng" packed into 15 bits (ISO 639-2/T, each letter − 0x60). */
const packedLanguage = (v: number) => String.fromCharCode(((v >> 10) & 31) + 0x60, ((v >> 5) & 31) + 0x60, (v & 31) + 0x60);

const SUBTITLE_HANDLERS = new Set(['sbtl', 'text', 'subt', 'clcp']);
/** Handler names that say nothing ("SubtitleHandler", "Core Media Text"). */
const GENERIC_NAME_RE = /handler$|^core media|^(apple |gpac )?text|^$/i;

function kindOf(format: string): { kind: EmbeddedKind; unreadable?: Unreadable } {
  if (format === 'tx3g' || format === 'text') return { kind: 'tx3g' };
  if (format === 'wvtt') return { kind: 'vtt' };
  return { kind: 'other', unreadable: 'format' };
}

/** Where every sample of a track lies and when it is shown. */
function sampleTable(b: Uint8Array, stbl: Box, timescale: number, shift: number): Sample[] {
  const stts = child(b, stbl, 'stts'), stsc = child(b, stbl, 'stsc'), stsz = child(b, stbl, 'stsz') ?? child(b, stbl, 'stz2');
  const stco = child(b, stbl, 'stco'), co64 = child(b, stbl, 'co64');
  if (!stts || !stsc || !stsz || (!stco && !co64)) return [];
  // Sizes.
  const sizes: number[] = [];
  if (stsz.type === 'stsz') {
    const fixed = u32(b, stsz.data + 4), count = u32(b, stsz.data + 8);
    for (let i = 0; i < count; i++) sizes.push(fixed || u32(b, stsz.data + 12 + i * 4));
  } else {
    const bits = b[stsz.data + 7], count = u32(b, stsz.data + 8);
    for (let i = 0; i < count; i++) {
      const at = stsz.data + 12;
      sizes.push(bits === 4 ? (b[at + (i >> 1)] >> (i % 2 ? 0 : 4)) & 15 : bits === 8 ? b[at + i] : u16(b, at + i * 2));
    }
  }
  // Chunk offsets.
  const chunks: number[] = [];
  const co = (stco ?? co64)!;
  for (let i = 0, n = u32(b, co.data + 4); i < n; i++) chunks.push(co === co64 ? u64(b, co.data + 8 + i * 8) : u32(b, co.data + 8 + i * 4));
  // Samples per chunk: runs of chunks with the same count.
  const runs: Array<{ first: number; per: number }> = [];
  for (let i = 0, n = u32(b, stsc.data + 4); i < n; i++) runs.push({ first: u32(b, stsc.data + 8 + i * 12), per: u32(b, stsc.data + 12 + i * 12) });
  // Durations.
  const deltas: number[] = [];
  for (let i = 0, n = u32(b, stts.data + 4); i < n && deltas.length < sizes.length; i++) {
    const count = u32(b, stts.data + 8 + i * 8), delta = u32(b, stts.data + 12 + i * 8);
    for (let k = 0; k < count && deltas.length < sizes.length; k++) deltas.push(delta);
  }

  const out: Sample[] = [];
  let sample = 0, time = 0;
  for (let r = 0; r < runs.length; r++) {
    const lastChunk = r + 1 < runs.length ? runs[r + 1].first - 1 : chunks.length;
    for (let c = runs[r].first; c <= lastChunk && sample < sizes.length; c++) {
      let offset = chunks[c - 1];
      for (let k = 0; k < runs[r].per && sample < sizes.length; k++, sample++) {
        const d = deltas[sample] ?? 0;
        out.push({ offset, size: sizes[sample], start: time / timescale + shift, end: (time + d) / timescale + shift });
        offset += sizes[sample];
        time += d;
      }
    }
  }
  return out;
}

/** Reads the track list from the "moov" box. */
export async function probeMp4(src: ByteSource): Promise<Mp4Info> {
  const top = await topBoxes(src);
  if (!top.some((x) => x.type === 'ftyp' || x.type === 'moov')) throw new MediaError('unknownContainer');
  const moovBox = top.find((x) => x.type === 'moov');
  if (!moovBox) throw new MediaError('damaged');
  const b = await src.read(moovBox.start, moovBox.end - moovBox.start);
  const moov: Box = { type: 'moov', data: moovBox.data - moovBox.start, end: b.length };
  const fragmented = !!child(b, moov, 'mvex');

  const mvhd = child(b, moov, 'mvhd');
  const movieScale = mvhd ? (b[mvhd.data] === 1 ? u32(b, mvhd.data + 20) : u32(b, mvhd.data + 12)) : 1000;
  const movieDuration = mvhd ? (b[mvhd.data] === 1 ? u64(b, mvhd.data + 24) : u32(b, mvhd.data + 16)) : 0;

  const tracks: Mp4Track[] = [];
  const audio: Mp4AudioTrack[] = [];
  for (const trak of boxes(b, moov.data, moov.end)) {
    if (trak.type !== 'trak') continue;
    const hdlr = path(b, trak, 'mdia', 'hdlr');
    const handler = hdlr ? fourcc(b, hdlr.data + 8) : '';
    if (!SUBTITLE_HANDLERS.has(handler) && handler !== 'soun') continue;
    const tkhd = child(b, trak, 'tkhd'), mdhd = path(b, trak, 'mdia', 'mdhd'), stbl = path(b, trak, 'mdia', 'minf', 'stbl');
    if (!tkhd || !mdhd || !stbl) continue;
    const v1 = b[tkhd.data] === 1;
    const number = u32(b, tkhd.data + (v1 ? 20 : 12));
    const enabled = (b[tkhd.data + 3] & 1) === 1;
    const m1 = b[mdhd.data] === 1;
    const timescale = u32(b, mdhd.data + (m1 ? 20 : 12)) || 1000;
    const elng = path(b, trak, 'mdia', 'elng');
    const lang = elng
      ? new TextDecoder().decode(b.subarray(elng.data + 4, elng.end)).replace(/\0.*$/, '')
      : packedLanguage(u16(b, mdhd.data + (m1 ? 32 : 20)));
    // QuickTime writes the name as a Pascal string, MP4 as a C string.
    let name = '';
    if (hdlr && hdlr.end > hdlr.data + 24) {
      const raw = b.subarray(hdlr.data + 24, hdlr.end);
      name = new TextDecoder().decode(raw[0] === raw.length - 1 ? raw.subarray(1) : raw).replace(/\0.*$/s, '').trim();
      if (GENERIC_NAME_RE.test(name)) name = '';
    }
    const stsd = child(b, stbl, 'stsd');
    const format = stsd && stsd.end >= stsd.data + 16 ? fourcc(b, stsd.data + 12) : '';
    let { kind, unreadable } = kindOf(format);
    // The edit list moves the whole track: an empty edit first is a delay, a media time is a cut at the start.
    let shift = 0;
    const elst = path(b, trak, 'edts', 'elst');
    if (elst) {
      const e1 = b[elst.data] === 1, n = u32(b, elst.data + 4), step = e1 ? 20 : 12;
      for (let i = 0; i < n; i++) {
        const at = elst.data + 8 + i * step;
        const duration = e1 ? u64(b, at) : u32(b, at), media = e1 ? i64(b, at + 8) : u32(b, at + 4) | 0;
        if (media === -1) shift += duration / movieScale;
        else { shift -= media / timescale; break; }
      }
    }
    const samples = sampleTable(b, stbl, timescale, shift);
    if (handler === 'soun') {
      const entry = stsd ? [...boxes(b, stsd.data + 8, stsd.end)][0] : undefined;
      if (entry) audio.push({ number, lang: languageCode(lang), name, isDefault: enabled, samples, ...audioEntry(b, entry) });
      continue;
    }
    if (!unreadable && !samples.length && fragmented) unreadable = 'format';
    tracks.push({ number, codec: format || handler, kind, unreadable, lang: languageCode(lang), name, isDefault: enabled, forced: false, hearingImpaired: false, samples });
  }
  return { container: 'mp4', duration: movieDuration ? movieDuration / movieScale : undefined, tracks, audio };
}

/** MPEG-4 descriptors (tag, size in up to four 7-bit bytes, content). */
function* descriptors(b: Uint8Array, start: number, end: number): Generator<{ tag: number; data: number; end: number }> {
  for (let p = start; p + 2 <= end;) {
    const tag = b[p++];
    let size = 0;
    for (let k = 0; k < 4; k++) { const v = b[p++]; size = (size << 7) | (v & 0x7f); if (!(v & 0x80)) break; }
    yield { tag, data: p, end: Math.min(end, p + size) };
    p += size;
  }
}

/** The decoder setup in "esds": the object type (0x40 AAC, 0x69/0x6B MP3) and its specific info (AAC config). */
function esdsInfo(b: Uint8Array, esds: Box): { oti: number; config?: Uint8Array } {
  for (const es of descriptors(b, esds.data + 4, esds.end)) {
    if (es.tag !== 3) continue;
    let p = es.data + 2;
    const flags = b[p++];
    if (flags & 0x80) p += 2;
    if (flags & 0x40) p += 1 + b[p];
    if (flags & 0x20) p += 2;
    for (const dc of descriptors(b, p, es.end)) {
      if (dc.tag !== 4) continue;
      const oti = b[dc.data];
      for (const ds of descriptors(b, dc.data + 13, dc.end)) if (ds.tag === 5) return { oti, config: b.slice(ds.data, ds.end) };
      return { oti };
    }
  }
  return { oti: 0 };
}

/** A sound sample entry: codec, channels, rate and decoder setup (QuickTime versions 1 and 2 have longer entries). */
function audioEntry(b: Uint8Array, e: Box): Pick<AudioTrackInfo, 'codec' | 'kind' | 'sampleRate' | 'channels' | 'config'> {
  const version = u16(b, e.data + 8);
  const channels = u16(b, e.data + 16);
  let sampleRate = u32(b, e.data + 24) / 65536;
  if (version === 2) sampleRate = new DataView(b.buffer, b.byteOffset + e.data + 32, 8).getFloat64(0);
  const inner = e.data + (version === 1 ? 44 : version === 2 ? 64 : 28);
  const kids = [...boxes(b, inner, e.end)];
  const find = (t: string) => kids.find((k) => k.type === t) ?? [...boxes(b, kids.find((k) => k.type === 'wave')?.data ?? 0, kids.find((k) => k.type === 'wave')?.end ?? 0)].find((k) => k.type === t);
  const base = { codec: e.type, sampleRate, channels };
  switch (e.type) {
    case 'mp4a': {
      const esds = find('esds');
      const { oti, config } = esds ? esdsInfo(b, esds) : { oti: 0x40, config: undefined };
      return { ...base, kind: oti === 0x69 || oti === 0x6b ? 'mp3' : 'aac', config };
    }
    case 'ac-3': return { ...base, kind: 'ac3' };
    case 'ec-3': return { ...base, kind: 'eac3' };
    case 'Opus': return { ...base, kind: 'opus' };
    case 'fLaC': { const d = find('dfLa'); return { ...base, kind: 'flac', config: d ? new Uint8Array([0x66, 0x4c, 0x61, 0x43, ...b.subarray(d.data + 4, d.end)]) : undefined }; }
    case '.mp3': return { ...base, kind: 'mp3' };
    case 'dtsc': case 'dtsh': case 'dtsl': return { ...base, kind: 'dts' };
    default: return { ...base, kind: 'other' };
  }
}

/** Reads one sound track: the samples in `ranges` (or all), in file order, as few reads as possible. */
export async function readMp4Audio(
  src: ByteSource, info: Mp4Info, number: number, ranges: TimeRanges, onBlock: AudioBlock, onProgress?: (share: number) => void, signal?: AbortSignal,
): Promise<void> {
  const track = info.audio.find((t) => t.number === number);
  if (!track) throw new MediaError('noAudio');
  const inRange = (s: Sample) => !ranges.length || ranges.some(([a, b]) => s.end >= a && s.start <= b);
  const samples = track.samples.filter((s) => s.size > 0 && s.offset + s.size <= src.size && inRange(s));
  for (let i = 0; i < samples.length;) {
    checkSignal(signal);
    let j = i + 1;
    // Neighbouring samples (sound is stored in chunks) come in one read, up to 4 MB.
    while (j < samples.length && samples[j].offset >= samples[j - 1].offset && samples[j].offset - (samples[j - 1].offset + samples[j - 1].size) < 64 * 1024
      && samples[j].offset + samples[j].size - samples[i].offset < 4 << 20) j++;
    const from = samples[i].offset;
    const bytes = await src.read(from, samples[j - 1].offset + samples[j - 1].size - from);
    for (let k = i; k < j; k++) {
      const s = samples[k];
      await onBlock(s.start, [bytes.subarray(s.offset - from, s.offset - from + s.size)]);
    }
    i = j;
    onProgress?.(i / samples.length);
  }
  onProgress?.(1);
}

const FACE: Array<[number, string]> = [[1, 'b'], [2, 'i'], [4, 'u']];

/** A timed-text sample: 16-bit length, the text, then style boxes (bold/italic/underline runs by character). */
function tx3gText(s: Uint8Array): string {
  if (s.length < 2) return '';
  const n = Math.min(u16(s, 0), s.length - 2);
  const raw = s.subarray(2, 2 + n);
  const text = raw[0] === 0xfe && raw[1] === 0xff ? new TextDecoder('utf-16be').decode(raw.subarray(2)) : new TextDecoder().decode(raw);
  const chars = [...text];
  const open: string[][] = chars.map(() => []), close: string[][] = chars.map(() => []);
  for (const box of boxes(s, 2 + n, s.length)) {
    if (box.type !== 'styl') continue;
    for (let i = 0, count = u16(s, box.data); i < count; i++) {
      const at = box.data + 2 + i * 12;
      if (at + 12 > box.end) break;
      const from = u16(s, at), to = Math.min(u16(s, at + 2), chars.length), face = s[at + 6];
      if (from >= to) continue;
      for (const [bit, tag] of FACE) if (face & bit) { open[from].push(`<${tag}>`); close[to - 1].unshift(`</${tag}>`); }
    }
  }
  const out = chars.map((c, i) => open[i].join('') + c + close[i].join('')).join('');
  return normalizeTags(out.replace(/\r\n?/g, '\n')).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

/** WebVTT cue text as SubRip text: voice and class marks dropped, entities written out. */
export const vttText = (text: string) => normalizeTags(text.replace(/\r\n?/g, '\n'))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .split('\n').map((l) => l.trim()).filter(Boolean).join('\n');

/** A WebVTT sample: one "vttc" box per cue on screen, its text in "payl". */
function wvttTexts(s: Uint8Array): string[] {
  const out: string[] = [];
  for (const box of boxes(s, 0, s.length)) {
    if (box.type !== 'vttc') continue;
    const payl = child(s, box, 'payl');
    if (payl) out.push(vttText(new TextDecoder().decode(s.subarray(payl.data, payl.end))));
  }
  return out.filter(Boolean);
}

/** Takes the chosen tracks out: the samples are read where the table says, in as few reads as possible. */
export async function extractMp4(src: ByteSource, info: Mp4Info, numbers: readonly number[], onProgress?: (share: number) => void, signal?: AbortSignal): Promise<ExtractedTrack[]> {
  const wanted = info.tracks.filter((t) => numbers.includes(t.number) && !t.unreadable);
  const total = wanted.reduce((n, t) => n + t.samples.length, 0) || 1;
  let done = 0;
  const out: ExtractedTrack[] = [];
  for (const track of wanted) {
    const list: Array<Omit<Cue, 'id'>> = [];
    const samples = track.samples.filter((x) => x.size > 2 && x.offset + x.size <= src.size);
    for (let i = 0; i < samples.length;) {
      checkSignal(signal);
      // Samples lying one after another are read together.
      let j = i + 1;
      while (j < samples.length && samples[j].offset === samples[j - 1].offset + samples[j - 1].size && samples[j].offset + samples[j].size - samples[i].offset < 1 << 20) j++;
      const bytes = await src.read(samples[i].offset, samples[j - 1].offset + samples[j - 1].size - samples[i].offset);
      for (let k = i; k < j; k++) {
        const s = samples[k];
        // A sample with no duration is never on screen.
        if (s.end - s.start < 0.001) continue;
        const data = bytes.subarray(s.offset - samples[i].offset, s.offset - samples[i].offset + s.size);
        const texts = track.kind === 'vtt' ? wvttTexts(data) : [tx3gText(data)];
        for (const text of texts) if (text) list.push({ start: Math.round(s.start * 1000) / 1000, end: Math.round(s.end * 1000) / 1000, text });
      }
      done += j - i;
      onProgress?.(done / total);
      i = j;
    }
    out.push({ number: track.number, cues: orderCues(list) });
  }
  onProgress?.(1);
  return out;
}
