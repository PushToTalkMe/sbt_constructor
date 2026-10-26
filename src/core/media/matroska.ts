/**
 * Subtitles inside Matroska (.mkv) and WebM files.
 *
 * The file is a tree of EBML elements: Segment → Info, Tracks, Clusters (a few seconds of every track each), Cues…
 * The track list is at the start and read at once. Subtitle frames are scattered through the clusters between
 * video and audio, so taking them out means one pass over the whole file — only the headers of other tracks' frames
 * are looked at, nothing is decoded.
 */
import { assToText, formatAssTime, orderCues } from '../formats/ass';
import { normalizeTags } from '../formats/tags';
import type { Cue } from '../model/types';
import { vttText } from './mp4';
import { blockSegments, pgsPictures } from './pgs';
import { closeOpenEnds, type PictureSub } from './pictures';
import { bytesSource, checkSignal, Window, type ByteSource } from './source';
import { decodeSpu, parseVobSubIdx } from './vobsub';
import {
  languageCode, MediaError, type AudioBlock, type AudioKind, type AudioTrackInfo, type EmbeddedKind, type EmbeddedTrack, type ExtractedTrack,
  type MediaInfo, type TimeRanges, type Unreadable,
} from './types';

const ID = {
  EBML: 0x1a45dfa3, DocType: 0x4282, Segment: 0x18538067,
  SeekHead: 0x114d9b74, Seek: 0x4dbb, SeekID: 0x53ab, SeekPosition: 0x53ac,
  Info: 0x1549a966, TimestampScale: 0x2ad7b1, Duration: 0x4489,
  Tracks: 0x1654ae6b, TrackEntry: 0xae, TrackNumber: 0xd7, TrackType: 0x83, CodecID: 0x86, CodecPrivate: 0x63a2,
  Language: 0x22b59c, LanguageBCP47: 0x22b59d, Name: 0x536e, FlagDefault: 0x88, FlagForced: 0x55aa, FlagHearingImpaired: 0x55ab,
  DefaultDuration: 0x23e383,
  ContentEncodings: 0x6d80, ContentEncoding: 0x6240, ContentEncodingOrder: 0x5031, ContentEncodingScope: 0x5032,
  ContentEncodingType: 0x5033, ContentCompression: 0x5034, ContentCompAlgo: 0x4254, ContentCompSettings: 0x4255,
  Cluster: 0x1f43b675, Timestamp: 0xe7, SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1, BlockDuration: 0x9b,
  Cues: 0x1c53bb6b, CuePoint: 0xbb, CueTime: 0xb3, CueTrackPositions: 0xb7, CueTrack: 0xf7, CueClusterPosition: 0xf1,
  CueRelativePosition: 0xf0, CueDuration: 0xb2,
  Audio: 0xe1, SamplingFrequency: 0xb5, Channels: 0x9f, BitDepth: 0x6264,
  Attachments: 0x1941a469, Chapters: 0x1043a770, Tags: 0x1254c367,
} as const;

/** Elements that sit directly in the Segment: one of them ends a cluster of unknown size. */
const TOP_LEVEL = new Set<number>([ID.SeekHead, ID.Info, ID.Tracks, ID.Cluster, ID.Cues, ID.Attachments, ID.Chapters, ID.Tags]);
const SUBTITLE_TYPE = 0x11;
const AUDIO_TYPE = 0x02;

interface Element {
  id: number;
  /** Where the content starts (after the id and size). */
  data: number;
  /** Content size; −1 when the file left it open ("unknown size"). */
  size: number;
}

/** Length of a variable-size integer from its first byte (0 = invalid). */
const vintLength = (first: number) => (first === 0 ? 0 : Math.clz32(first) - 23);

/** Reads an element header from a byte array; null when it does not fit or is damaged. */
function headerAt(buf: Uint8Array, i: number, limit = buf.length): Element | null {
  if (i >= limit) return null;
  const idLen = vintLength(buf[i]);
  if (idLen < 1 || idLen > 4 || i + idLen >= limit) return null;
  let id = 0;
  for (let k = 0; k < idLen; k++) id = id * 256 + buf[i + k];
  const at = i + idLen;
  const sizeLen = vintLength(buf[at]);
  if (sizeLen < 1 || at + sizeLen > limit) return null;
  let size = buf[at] & (0xff >> sizeLen);
  let unknown = size === (0xff >> sizeLen);
  for (let k = 1; k < sizeLen; k++) {
    size = size * 256 + buf[at + k];
    if (buf[at + k] !== 0xff) unknown = false;
  }
  return { id, data: at + sizeLen, size: unknown ? -1 : size };
}

/** Children of a master element held in memory. */
function* children(buf: Uint8Array, start: number, end: number): Generator<Element> {
  for (let i = start; i < end;) {
    const el = headerAt(buf, i, end);
    if (!el || el.size < 0) return;
    yield el;
    i = el.data + el.size;
  }
}

const uint = (buf: Uint8Array, el: Element) => { let v = 0; for (let k = 0; k < el.size; k++) v = v * 256 + buf[el.data + k]; return v; };
const float = (buf: Uint8Array, el: Element) => {
  const view = new DataView(buf.buffer, buf.byteOffset + el.data, el.size);
  return el.size === 4 ? view.getFloat32(0) : el.size === 8 ? view.getFloat64(0) : 0;
};
const utf8 = new TextDecoder('utf-8');
const str = (buf: Uint8Array, el: Element) => utf8.decode(buf.subarray(el.data, el.data + el.size)).replace(/\0+$/, '');
const bytes = (buf: Uint8Array, el: Element) => buf.slice(el.data, el.data + el.size);

/** An element header at a file position (through the window). */
async function headerIn(w: Window, at: number): Promise<Element | null> {
  const n = Math.min(12, w.size - at);
  if (n < 2 || !(await w.need(at, n))) return null;
  const el = headerAt(w.view(at, n), 0);
  return el && { id: el.id, data: at + el.data, size: el.size };
}

/** The content of an element, in memory. */
async function contentOf(w: Window, el: Element): Promise<Uint8Array | null> {
  if (el.size < 0 || !(await w.need(el.data, el.size))) return null;
  return w.view(el.data, el.size).slice();
}

interface Encoding {
  order: number;
  /** 1 — frames, 2 — the codec header. */
  scope: number;
  /** null — encrypted; 0 — zlib; 3 — header stripping; others not supported. */
  algo: number | null;
  settings?: Uint8Array;
}

/** A subtitle track as Matroska describes it. */
export interface MkvTrack extends EmbeddedTrack {
  codecPrivate?: Uint8Array;
  encodings: Encoding[];
  /** Nanoseconds; used when a frame has no duration of its own. */
  defaultDuration?: number;
}

/** A sound track as Matroska describes it. */
export interface MkvAudioTrack extends AudioTrackInfo {
  encodings: Encoding[];
}

export interface MkvInfo extends MediaInfo {
  tracks: MkvTrack[];
  audio: MkvAudioTrack[];
  /** Nanoseconds per timestamp unit. */
  scale: number;
  /** Where the segment's content starts (positions in the index count from here), the first cluster, the end. */
  segment: number;
  firstCluster: number;
  end: number;
  /** Where the index (Cues) is, when the file has one. */
  cues?: number;
}

function kindOf(codec: string): { kind: EmbeddedKind; unreadable?: Unreadable } {
  if (/^S_TEXT\/(UTF8|ASCII)$/.test(codec)) return { kind: 'srt' };
  if (/^S_(TEXT\/)?ASS$/.test(codec)) return { kind: 'ass' };
  if (/^S_(TEXT\/)?SSA$/.test(codec)) return { kind: 'ssa' };
  if (/^(S_TEXT\/WEBVTT|D_WEBVTT\/)/.test(codec)) return { kind: 'vtt' };
  // Blu-ray and DVD pictures can have their text recognized; other picture formats cannot be read.
  if (/^(S_HDMV\/PGS|S_VOBSUB)/.test(codec)) return { kind: 'image' };
  if (/^(S_DVBSUB|S_IMAGE\/)/.test(codec)) return { kind: 'image', unreadable: 'image' };
  return { kind: 'other', unreadable: 'format' };
}

function parseEncodings(buf: Uint8Array, el: Element): Encoding[] {
  const out: Encoding[] = [];
  for (const enc of children(buf, el.data, el.data + el.size)) {
    if (enc.id !== ID.ContentEncoding) continue;
    const e: Encoding = { order: 0, scope: 1, algo: 0 };
    let type = 0;
    for (const c of children(buf, enc.data, enc.data + enc.size)) {
      if (c.id === ID.ContentEncodingOrder) e.order = uint(buf, c);
      else if (c.id === ID.ContentEncodingScope) e.scope = uint(buf, c);
      else if (c.id === ID.ContentEncodingType) type = uint(buf, c);
      else if (c.id === ID.ContentCompression) {
        for (const x of children(buf, c.data, c.data + c.size)) {
          if (x.id === ID.ContentCompAlgo) e.algo = uint(buf, x);
          else if (x.id === ID.ContentCompSettings) e.settings = bytes(buf, x);
        }
      }
    }
    if (type !== 0) e.algo = null;
    out.push(e);
  }
  return out.sort((a, b) => b.order - a.order);
}

const AUDIO_KINDS: Array<[RegExp, AudioKind]> = [
  [/^A_AAC/, 'aac'], [/^A_AC3/, 'ac3'], [/^A_EAC3/, 'eac3'], [/^A_DTS/, 'dts'], [/^A_MPEG\/L3/, 'mp3'], [/^A_MPEG\/L2/, 'mp2'],
  [/^A_OPUS/, 'opus'], [/^A_VORBIS/, 'vorbis'], [/^A_FLAC/, 'flac'], [/^A_PCM\/(INT|FLOAT)/, 'pcm'],
];

function parseTracks(buf: Uint8Array): { subtitles: MkvTrack[]; audio: MkvAudioTrack[] } {
  const out: MkvTrack[] = [];
  const audio: MkvAudioTrack[] = [];
  for (const entry of children(buf, 0, buf.length)) {
    if (entry.id !== ID.TrackEntry) continue;
    let number = 0, type = 0, codec = '', language = 'eng', bcp47 = '', name = '';
    let isDefault = true, forced = false, hearingImpaired = false;
    let codecPrivate: Uint8Array | undefined, defaultDuration: number | undefined, encodings: Encoding[] = [];
    let sampleRate = 0, channels = 0, bits = 0;
    for (const c of children(buf, entry.data, entry.data + entry.size)) {
      switch (c.id) {
        case ID.Audio:
          for (const a of children(buf, c.data, c.data + c.size)) {
            if (a.id === ID.SamplingFrequency) sampleRate = float(buf, a);
            else if (a.id === ID.Channels) channels = uint(buf, a);
            else if (a.id === ID.BitDepth) bits = uint(buf, a);
          }
          break;
        case ID.TrackNumber: number = uint(buf, c); break;
        case ID.TrackType: type = uint(buf, c); break;
        case ID.CodecID: codec = str(buf, c); break;
        case ID.CodecPrivate: codecPrivate = bytes(buf, c); break;
        case ID.Language: language = str(buf, c); break;
        case ID.LanguageBCP47: bcp47 = str(buf, c); break;
        case ID.Name: name = str(buf, c); break;
        case ID.FlagDefault: isDefault = uint(buf, c) === 1; break;
        case ID.FlagForced: forced = uint(buf, c) === 1; break;
        case ID.FlagHearingImpaired: hearingImpaired = uint(buf, c) === 1; break;
        case ID.DefaultDuration: defaultDuration = uint(buf, c); break;
        case ID.ContentEncodings: encodings = parseEncodings(buf, c); break;
      }
    }
    if (type === AUDIO_TYPE && number) {
      audio.push({
        number, codec, kind: AUDIO_KINDS.find(([re]) => re.test(codec))?.[1] ?? 'other', lang: languageCode(bcp47 || language), name: name.trim(), isDefault,
        sampleRate, channels, config: codecPrivate, encodings, ...(codec.startsWith('A_PCM') ? { bits, bigEndian: codec.includes('/BIG') } : {}),
      });
      continue;
    }
    if (type !== SUBTITLE_TYPE || !number) continue;
    let { kind, unreadable } = kindOf(codec);
    if (!unreadable && encodings.some((e) => e.algo === null)) unreadable = 'encrypted';
    else if (!unreadable && encodings.some((e) => e.algo !== 0 && e.algo !== 3)) unreadable = 'compression';
    const pictures = kind === 'image' && !unreadable ? (codec.startsWith('S_VOBSUB') ? 'vobsub' as const : 'pgs' as const) : undefined;
    out.push({
      number, codec, kind, unreadable, lang: languageCode(bcp47 || language), name: name.trim(), isDefault, forced, hearingImpaired,
      codecPrivate, encodings, defaultDuration, ...(pictures ? { pictures } : {}),
    });
  }
  return { subtitles: out, audio };
}

/** Reads the file's description: which subtitle tracks there are. Only the first megabytes are read. */
export async function probeMatroska(src: ByteSource): Promise<MkvInfo> {
  const w = new Window(src, 1 << 20);
  const ebml = await headerIn(w, 0);
  if (!ebml || ebml.id !== ID.EBML) throw new MediaError('unknownContainer');
  const head = await contentOf(w, ebml);
  let docType = 'matroska';
  if (head) for (const c of children(head, 0, head.length)) if (c.id === ID.DocType) docType = str(head, c);
  const seg = await headerIn(w, ebml.data + ebml.size);
  if (!seg || seg.id !== ID.Segment) throw new MediaError('damaged');
  const end = seg.size < 0 ? src.size : Math.min(src.size, seg.data + seg.size);

  let scale = 1_000_000, duration: number | undefined, tracks: ReturnType<typeof parseTracks> | null = null, firstCluster = -1, cues: number | undefined;
  const seeks = new Map<number, number>();
  const readInfo = (buf: Uint8Array) => {
    for (const c of children(buf, 0, buf.length)) {
      if (c.id === ID.TimestampScale) scale = uint(buf, c) || scale;
      else if (c.id === ID.Duration) duration = float(buf, c);
    }
  };
  const readAt = async (pos: number, id: number) => {
    const el = await headerIn(w, pos);
    return el && el.id === id ? contentOf(w, el) : null;
  };

  for (let pos = seg.data; pos < end;) {
    const el = await headerIn(w, pos);
    if (!el) break;
    if (el.id === ID.Cluster) { firstCluster = pos; break; }
    if (el.size < 0) break;
    if (el.id === ID.Cues) cues = pos;
    if (el.id === ID.SeekHead || el.id === ID.Info || el.id === ID.Tracks) {
      const buf = await contentOf(w, el);
      if (buf && el.id === ID.Info) readInfo(buf);
      if (buf && el.id === ID.Tracks) tracks = parseTracks(buf);
      if (buf && el.id === ID.SeekHead) {
        for (const s of children(buf, 0, buf.length)) {
          if (s.id !== ID.Seek) continue;
          let target = 0, at = -1;
          for (const c of children(buf, s.data, s.data + s.size)) {
            if (c.id === ID.SeekID) target = uint(buf, c);
            else if (c.id === ID.SeekPosition) at = uint(buf, c);
          }
          if (target && at >= 0 && !seeks.has(target)) seeks.set(target, seg.data + at);
        }
      }
    }
    pos = el.data + el.size;
  }
  // Some files keep the track list after the clusters; the index at the start says where.
  if (!tracks && seeks.has(ID.Tracks)) { const buf = await readAt(seeks.get(ID.Tracks)!, ID.Tracks); if (buf) tracks = parseTracks(buf); }
  if (duration === undefined && seeks.has(ID.Info)) { const buf = await readAt(seeks.get(ID.Info)!, ID.Info); if (buf) readInfo(buf); }
  if (!tracks) throw new MediaError('damaged');
  if (firstCluster < 0) firstCluster = seeks.get(ID.Cluster) ?? end;
  return {
    container: docType === 'webm' ? 'webm' : 'matroska',
    duration: duration !== undefined ? (duration * scale) / 1e9 : undefined,
    tracks: tracks.subtitles, audio: tracks.audio, scale, segment: seg.data, firstCluster, end, cues: cues ?? seeks.get(ID.Cues),
  };
}

interface Frame {
  /** Timestamp in units of `scale`. */
  time: number;
  duration?: number;
  data: Uint8Array;
}

/** zlib-compressed bytes → the original bytes. */
async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decode(data: Uint8Array, encodings: readonly Encoding[], scope: number): Promise<Uint8Array> {
  let out = data;
  for (const e of encodings) {
    if (!(e.scope & scope)) continue;
    if (e.algo === 0) out = await inflate(out);
    else if (e.algo === 3 && e.settings) { const x = new Uint8Array(e.settings.length + out.length); x.set(e.settings); x.set(out, e.settings.length); out = x; }
  }
  return out;
}

const frameText = (data: Uint8Array) => utf8.decode(data).replace(/\0+$/, '').replace(/\r\n?/g, '\n');

/** SSA/ASS frame: "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text". */
function assFields(text: string): string[] {
  const parts = text.split(',');
  return [...parts.slice(0, 8), parts.slice(8).join(',')];
}

/** Times of frames without a duration: until the next one, at most a few seconds. */
function withEnds(list: Array<{ start: number; end?: number; text: string }>): Array<Omit<Cue, 'id'>> {
  return list.map((c, i) => {
    if (c.end !== undefined) return { start: c.start, end: c.end, text: c.text };
    const next = list.slice(i + 1).find((n) => n.start > c.start)?.start;
    return { start: c.start, end: Math.min(c.start + 4, next ?? Infinity), text: c.text };
  });
}

/** Blu-ray (PGS) or DVD (VobSub) pictures of a track: their text is recognized later. */
async function toPictures(track: MkvTrack, frames: Frame[], scale: number): Promise<ExtractedTrack> {
  const sec = (units: number) => (units * scale) / 1e9;
  const blocks = await Promise.all(frames.map(async (f) => ({ time: sec(f.time), end: f.duration !== undefined ? sec(f.time + f.duration) : undefined, data: await decode(f.data, track.encodings, 1) })));
  let pictures: PictureSub[];
  if (track.pictures === 'vobsub') {
    // The track's private data is the .idx text: picture size and colours.
    const idx = parseVobSubIdx(track.codecPrivate ? frameText(await decode(track.codecPrivate, track.encodings, 2)) : '');
    pictures = blocks.flatMap((b) => {
      const pic = decodeSpu(b.data, b.time, idx);
      if (pic && !Number.isFinite(pic.end) && b.end !== undefined) pic.end = b.end;
      return pic ? [pic] : [];
    });
    pictures = closeOpenEnds(pictures);
  } else {
    pictures = pgsPictures(blocks.flatMap((b) => [...blockSegments(b.data, b.time)]));
  }
  return { number: track.number, cues: [], pictures };
}

async function toExtracted(track: MkvTrack, frames: Frame[], scale: number): Promise<ExtractedTrack> {
  if (track.pictures) return toPictures(track, frames, scale);
  const sec = (units: number) => Math.round((units * scale) / 1e6) / 1000;
  const fallback = track.defaultDuration ? track.defaultDuration / scale : undefined;
  const list: Array<{ start: number; end?: number; text: string; fields?: string[] }> = [];
  for (const f of frames) {
    const text = frameText(await decode(f.data, track.encodings, 1));
    const duration = f.duration ?? fallback;
    const start = sec(f.time), end = duration !== undefined ? sec(f.time + duration) : undefined;
    if (track.kind === 'ass' || track.kind === 'ssa') {
      const fields = assFields(text);
      list.push({ start, end, text: assToText(fields[8]), fields });
    } else if (track.kind === 'vtt') {
      list.push({ start, end, text: vttText(text) });
    } else {
      // Careless tags ("<\i>", "{\i1}") are repaired on the way out: the file should be a clean original.
      list.push({ start, end, text: normalizeTags(text).split('\n').map((l) => l.trim()).filter(Boolean).join('\n') });
    }
  }
  const cues = orderCues(withEnds(list.filter((c) => c.text)));
  if (track.kind !== 'ass' && track.kind !== 'ssa') return { number: track.number, cues };

  // The original script: the header from the track, the events in their original order, effects and all.
  let header = track.codecPrivate ? frameText(await decode(track.codecPrivate, track.encodings, 2)).trimEnd() : '[Script Info]\nScriptType: v4.00+';
  if (!/^\[Events\]/im.test(header)) {
    header += `\n\n[Events]\nFormat: ${track.kind === 'ssa' ? 'Marked' : 'Layer'}, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;
  }
  const events = withEnds(list).map((c, i) => ({ ...c, fields: list[i].fields! }))
    .sort((a, b) => Number(a.fields[0]) - Number(b.fields[0]) || a.start - b.start)
    .map((c) => {
      const [, layer, ...rest] = c.fields;
      return `Dialogue: ${layer},${formatAssTime(c.start)},${formatAssTime(c.end)},${rest.join(',')}`;
    });
  return { number: track.number, cues, script: `${header}\n${events.join('\n')}\n` };
}

type Frames = Map<number, Frame[]>;
type Progress = ((share: number) => void) | undefined;

const smallUint = (w: Window, el: Element) => uint(w.view(el.data, el.size), { id: el.id, data: 0, size: el.size });

/** A block's frame, when it belongs to a wanted track. Blocks of other tracks are not read beyond their first bytes. */
async function readBlock(w: Window, el: Element, wanted: ReadonlySet<number>, clusterTime: number, duration?: number): Promise<{ track: number; frame: Frame } | null> {
  if (el.size < 4 || !(await w.need(el.data, Math.min(el.size, 12)))) return null;
  const trackLen = vintLength(w.byte(el.data));
  if (trackLen < 1 || trackLen > 8) return null;
  let track = w.byte(el.data) & (0xff >> trackLen);
  for (let k = 1; k < trackLen; k++) track = track * 256 + w.byte(el.data + k);
  if (!wanted.has(track) || el.size < trackLen + 3 || !(await w.need(el.data, el.size))) return null;
  const head = w.view(el.data + trackLen, 3);
  const relative = (head[0] << 24 >> 16) | head[1];
  // Laced frames (several in one block) are never used for subtitles.
  if (head[2] & 0x06) return null;
  return { track, frame: { time: clusterTime + relative, duration, data: w.view(el.data + trackLen + 3, el.size - trackLen - 3).slice() } };
}

/** A SimpleBlock, or a BlockGroup with its Block and BlockDuration. */
async function readAnyBlock(w: Window, el: Element, wanted: ReadonlySet<number>, clusterTime: number) {
  if (el.id === ID.SimpleBlock) return readBlock(w, el, wanted, clusterTime);
  if (el.id !== ID.BlockGroup) return null;
  let block: Element | null = null, duration: number | undefined;
  for (let q = el.data; q < el.data + el.size;) {
    const g = await headerIn(w, q);
    if (!g || g.size < 0) break;
    if (g.id === ID.Block) block = g;
    else if (g.id === ID.BlockDuration && (await w.need(g.data, g.size))) duration = smallUint(w, g);
    q = g.data + g.size;
  }
  return block && readBlock(w, block, wanted, clusterTime, duration);
}

/**
 * Fast way: the index (Cues) of files made by MKVToolNix or ffmpeg lists every subtitle frame with its cluster and
 * place inside it, so only those few bytes are read. Null when the index does not list the tracks, or does not match
 * the file — then the whole file is read.
 */
async function framesFromIndex(src: ByteSource, info: MkvInfo, wanted: ReadonlySet<number>, onProgress: Progress, signal?: AbortSignal): Promise<Frames | null> {
  if (info.cues === undefined) return null;
  const w = new Window(src, 1 << 20);
  const el = await headerIn(w, info.cues);
  if (!el || el.id !== ID.Cues || el.size < 0 || el.size > 64 << 20) return null;
  const buf = await contentOf(w, el);
  if (!buf) return null;
  const entries: Array<{ track: number; time: number; cluster: number; rel: number; duration?: number }> = [];
  for (const point of children(buf, 0, buf.length)) {
    if (point.id !== ID.CuePoint) continue;
    let time = -1;
    const positions: Array<{ track: number; cluster: number; rel?: number; duration?: number }> = [];
    for (const c of children(buf, point.data, point.data + point.size)) {
      if (c.id === ID.CueTime) time = uint(buf, c);
      if (c.id !== ID.CueTrackPositions) continue;
      const p: { track: number; cluster: number; rel?: number; duration?: number } = { track: 0, cluster: -1 };
      for (const x of children(buf, c.data, c.data + c.size)) {
        if (x.id === ID.CueTrack) p.track = uint(buf, x);
        else if (x.id === ID.CueClusterPosition) p.cluster = uint(buf, x);
        else if (x.id === ID.CueRelativePosition) p.rel = uint(buf, x);
        else if (x.id === ID.CueDuration) p.duration = uint(buf, x);
      }
      positions.push(p);
    }
    for (const p of positions) {
      if (!wanted.has(p.track)) continue;
      if (p.rel === undefined || p.cluster < 0 || time < 0) return null;
      entries.push({ track: p.track, time, cluster: p.cluster, rel: p.rel, duration: p.duration });
    }
  }
  if ([...wanted].some((n) => !entries.some((e) => e.track === n))) return null;

  // Every frame needs its cluster's header and the frame itself — a few bytes each. Reading from a file costs about the
  // same for 12 bytes or 200 KB, so neighbouring pieces are read together.
  const unique = [...new Map(entries.map((e) => [`${e.cluster}:${e.rel}`, e])).values()].sort((a, b) => a.cluster - b.cluster || a.rel - b.rel);
  const ranges: Array<[number, number]> = [];
  for (const cluster of new Set(unique.map((e) => e.cluster))) ranges.push([info.segment + cluster, info.segment + cluster + 12]);
  // The cluster's size field takes 1–8 bytes, so the frame starts 5–12 bytes after the cluster plus its place inside.
  for (const e of unique) ranges.push([info.segment + e.cluster + 5 + e.rel, info.segment + e.cluster + 12 + e.rel + FRAME_GUESS]);
  const pieces = await readPieces(src, ranges, signal, onProgress);

  const frames: Frames = new Map([...wanted].map((n) => [n, []]));
  for (const e of unique) {
    const clusterAt = info.segment + e.cluster;
    const head = pieces(clusterAt, 12);
    const c = head && headerAt(head, 0);
    if (!c || c.id !== ID.Cluster) return null;
    const at = clusterAt + c.data + e.rel;
    const top = pieces(at, 12) ?? (await src.read(at, 12));
    const el = headerAt(top, 0);
    if (!el || el.size < 0) return null;
    const bytes = pieces(at, el.data + el.size) ?? (await src.read(at, el.data + el.size));
    const got = await readAnyBlock(new Window(bytesSource(bytes)), el, wanted, 0);
    if (!got || got.track !== e.track) return null;
    frames.get(e.track)!.push({ ...got.frame, time: e.time, duration: got.frame.duration ?? e.duration });
  }
  return frames;
}

/** How many bytes of a subtitle frame are read up front (longer ones are read again in full). */
const FRAME_GUESS = 2048;
/** Pieces closer than this are read in one go; one read stays below MAX_SPAN. */
const MERGE_GAP = 256 * 1024;
const MAX_SPAN = 4 * 1024 * 1024;

/**
 * Reads many small pieces of a big file: close ones together, several requests at a time.
 * Returns a lookup: the bytes [at, at + n) when they were read, otherwise null.
 */
async function readPieces(src: ByteSource, ranges: Array<[number, number]>, signal?: AbortSignal, onProgress?: Progress): Promise<(at: number, n: number) => Uint8Array | null> {
  const spans: Array<[number, number]> = [];
  for (const [s, e] of ranges.map(([s, e]): [number, number] => [Math.max(0, s), Math.min(src.size, e)]).filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0])) {
    const last = spans[spans.length - 1];
    if (last && s - last[1] <= MERGE_GAP && Math.max(e, last[1]) - last[0] <= MAX_SPAN) last[1] = Math.max(last[1], e);
    else spans.push([s, e]);
  }
  const data: Uint8Array[] = new Array(spans.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < spans.length) {
      checkSignal(signal);
      const i = next++;
      data[i] = await src.read(spans[i][0], spans[i][1] - spans[i][0]);
      if (++done % 32 === 0) onProgress?.(done / spans.length);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return (at, n) => {
    let lo = 0, hi = spans.length - 1, found = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (spans[mid][0] <= at) { found = mid; lo = mid + 1; } else hi = mid - 1; }
    if (found < 0) return null;
    const off = at - spans[found][0];
    return off + n <= data[found].length ? data[found].subarray(off, off + n) : null;
  };
}

/** Sure way: one pass over every cluster. */
async function framesByScan(src: ByteSource, info: MkvInfo, wanted: ReadonlySet<number>, onProgress: Progress, signal?: AbortSignal): Promise<Frames> {
  const w = new Window(src);
  const frames: Frames = new Map([...wanted].map((n) => [n, []]));
  let lastReport = 0;
  for (let pos = info.firstCluster; pos < info.end;) {
    checkSignal(signal);
    const el = await headerIn(w, pos);
    if (!el) break;
    if (el.id !== ID.Cluster) {
      if (el.size < 0) break;
      pos = el.data + el.size;
      continue;
    }
    const clusterEnd = el.size < 0 ? info.end : Math.min(info.end, el.data + el.size);
    let clusterTime = 0;
    let p = el.data;
    while (p < clusterEnd) {
      const c = await headerIn(w, p);
      // A cluster of unknown size ends where the next top-level element begins.
      if (!c || c.size < 0 || (el.size < 0 && TOP_LEVEL.has(c.id))) break;
      if (c.id === ID.Timestamp && (await w.need(c.data, c.size))) clusterTime = smallUint(w, c);
      else {
        const got = await readAnyBlock(w, c, wanted, clusterTime);
        if (got) frames.get(got.track)!.push(got.frame);
      }
      p = c.data + c.size;
    }
    pos = el.size < 0 ? p : clusterEnd;
    if (onProgress && pos - lastReport > 4 * 1024 * 1024) { lastReport = pos; onProgress(Math.min(1, pos / info.end)); }
  }
  return frames;
}

/**
 * Takes the chosen subtitle tracks out of the file: through the index when it lists them, otherwise in one pass
 * over the clusters. `onProgress` gets 0…1; `signal` stops the work.
 */
export async function extractMatroska(src: ByteSource, info: MkvInfo, numbers: readonly number[], onProgress?: Progress, signal?: AbortSignal, mode: 'auto' | 'scan' = 'auto'): Promise<ExtractedTrack[]> {
  const tracks = new Map(info.tracks.filter((t) => numbers.includes(t.number) && !t.unreadable).map((t) => [t.number, t]));
  if (!tracks.size) return [];
  const wanted = new Set(tracks.keys());
  const indexed = mode === 'auto' ? await framesFromIndex(src, info, wanted, onProgress, signal) : null;
  const frames = indexed ?? (await framesByScan(src, info, wanted, onProgress, signal));
  onProgress?.(1);
  const out: ExtractedTrack[] = [];
  for (const [n, track] of tracks) out.push({ ...(await toExtracted(track, frames.get(n)!, info.scale)), via: indexed ? 'index' : 'scan' });
  return out;
}

// ---------------------------------------------------------------- sound

/** Where clusters start and when (from the index), for jumping to a moment of the film. */
async function clusterIndex(src: ByteSource, info: MkvInfo): Promise<Array<{ time: number; pos: number }> | null> {
  if (info.cues === undefined) return null;
  const w = new Window(src, 1 << 20);
  const el = await headerIn(w, info.cues);
  if (!el || el.id !== ID.Cues || el.size < 0 || el.size > 64 << 20) return null;
  const buf = await contentOf(w, el);
  if (!buf) return null;
  const seen = new Map<number, number>();
  for (const point of children(buf, 0, buf.length)) {
    if (point.id !== ID.CuePoint) continue;
    let time = -1;
    for (const c of children(buf, point.data, point.data + point.size)) {
      if (c.id === ID.CueTime) time = uint(buf, c);
      else if (c.id === ID.CueTrackPositions) {
        for (const x of children(buf, c.data, c.data + c.size)) {
          if (x.id === ID.CueClusterPosition && time >= 0) {
            const pos = info.segment + uint(buf, x);
            if (!seen.has(pos) || seen.get(pos)! > time) seen.set(pos, time);
          }
        }
      }
    }
  }
  const list = [...seen].map(([pos, time]) => ({ time: (time * info.scale) / 1e9, pos })).sort((a, b) => a.time - b.time);
  return list.length >= 2 ? list : null;
}

/** The frames of a block of one track: laced blocks (Xiph, EBML or fixed-size lacing) hold several. */
async function audioFrames(w: Window, el: Element, track: number): Promise<{ relative: number; frames: Uint8Array[] } | null> {
  if (el.size < 4 || !(await w.need(el.data, Math.min(el.size, 12)))) return null;
  const trackLen = vintLength(w.byte(el.data));
  if (trackLen < 1 || trackLen > 8) return null;
  let number = w.byte(el.data) & (0xff >> trackLen);
  for (let k = 1; k < trackLen; k++) number = number * 256 + w.byte(el.data + k);
  if (number !== track || el.size < trackLen + 4 || !(await w.need(el.data, el.size))) return null;
  const b = w.view(el.data, el.size);
  const relative = (b[trackLen] << 24 >> 16) | b[trackLen + 1];
  const lacing = (b[trackLen + 2] >> 1) & 3;
  let p = trackLen + 3;
  if (!lacing) return { relative, frames: [b.slice(p)] };
  const count = b[p++] + 1;
  const sizes: number[] = [];
  if (lacing === 1) { // Xiph: sizes as runs of 255
    for (let i = 0; i < count - 1; i++) {
      let size = 0, v = 255;
      while (v === 255 && p < b.length) { v = b[p++]; size += v; }
      sizes.push(size);
    }
  } else if (lacing === 3) { // EBML: the first size, then signed differences
    const vint = () => {
      const len = vintLength(b[p]);
      let v = b[p] & (0xff >> len);
      for (let k = 1; k < len; k++) v = v * 256 + b[p + k];
      p += len;
      return { v, len };
    };
    let size = vint().v;
    sizes.push(size);
    for (let i = 1; i < count - 1; i++) {
      const { v, len } = vint();
      size += v - (2 ** (7 * len - 1) - 1);
      sizes.push(size);
    }
  } else { // fixed: equal parts
    const each = Math.floor((b.length - p) / count);
    for (let i = 0; i < count - 1; i++) sizes.push(each);
  }
  const frames: Uint8Array[] = [];
  for (const size of sizes) { frames.push(b.slice(p, p + size)); p += size; }
  frames.push(b.slice(p));
  return { relative, frames };
}

/** Frames as the codec wrote them: header stripping (old MKVToolNix files) puts back the bytes it took off. */
function restore(frames: Uint8Array[], encodings: readonly Encoding[]): Uint8Array[] {
  const strip = encodings.find((e) => e.algo === 3 && e.scope & 1 && e.settings);
  if (!strip) return frames;
  return frames.map((f) => { const x = new Uint8Array(strip.settings!.length + f.length); x.set(strip.settings!); x.set(f, strip.settings!.length); return x; });
}

/**
 * Reads one sound track: the parts of the film in `ranges` (jumping there through the index when the file has one),
 * or the whole film. Blocks go to `onBlock` with their time in seconds.
 */
export async function readMatroskaAudio(
  src: ByteSource, info: MkvInfo, number: number, ranges: TimeRanges, onBlock: AudioBlock, onProgress?: Progress, signal?: AbortSignal,
): Promise<void> {
  const track = info.audio.find((t) => t.number === number);
  if (!track) throw new MediaError('noAudio');
  if (track.encodings.some((e) => e.algo !== 3)) throw new MediaError('codec');
  const index = ranges.length ? await clusterIndex(src, info) : null;
  // Stretches of the file to go through: from a cluster at or before each range's start to the range's end.
  const spans: Array<{ from: number; start: number; until: number }> = index
    ? ranges.map(([a, b]) => ({ from: [...index].reverse().find((c) => c.time <= a)?.pos ?? index[0].pos, start: a, until: b }))
    : [{ from: info.firstCluster, start: 0, until: Infinity }];
  const w = new Window(src);
  const toSec = (units: number) => (units * info.scale) / 1e9;
  let lastReport = 0;
  for (const [si, span] of spans.entries()) {
    for (let pos = span.from; pos < info.end;) {
      checkSignal(signal);
      const el = await headerIn(w, pos);
      if (!el) break;
      if (el.id !== ID.Cluster) {
        if (el.size < 0) break;
        pos = el.data + el.size;
        continue;
      }
      const clusterEnd = el.size < 0 ? info.end : Math.min(info.end, el.data + el.size);
      let clusterTime = 0, p = el.data, past = false;
      while (p < clusterEnd) {
        const c = await headerIn(w, p);
        if (!c || c.size < 0 || (el.size < 0 && TOP_LEVEL.has(c.id))) break;
        if (c.id === ID.Timestamp && (await w.need(c.data, c.size))) {
          clusterTime = smallUint(w, c);
          if (toSec(clusterTime) > span.until) { past = true; break; }
        } else if (c.id === ID.SimpleBlock || c.id === ID.BlockGroup) {
          let block: Element | null = c;
          if (c.id === ID.BlockGroup) {
            block = null;
            for (let q = c.data; q < c.data + c.size;) {
              const g = await headerIn(w, q);
              if (!g || g.size < 0) break;
              if (g.id === ID.Block) block = g;
              q = g.data + g.size;
            }
          }
          const got = block && (await audioFrames(w, block, number));
          if (got) await onBlock(toSec(clusterTime + got.relative), restore(got.frames, track.encodings));
        }
        p = c.data + c.size;
      }
      if (past) break;
      pos = el.size < 0 ? p : clusterEnd;
      if (onProgress) {
        const share = Number.isFinite(span.until)
          ? (si + Math.min(1, Math.max(0, (toSec(clusterTime) - span.start) / (span.until - span.start)))) / spans.length
          : pos / info.end;
        if (share - lastReport > 0.005) { lastReport = share; onProgress(share); }
      }
    }
  }
  onProgress?.(1);
}
