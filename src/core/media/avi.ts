/**
 * AVI: no subtitles inside, but its sound is needed to time subtitles by speech (XviD + AC-3 or MP3 rips).
 * The file is RIFF chunks: "hdrl" describes the streams, "movi" holds them in small pieces ("01wb" — sound of
 * stream 1), files over 1 GB continue in "AVIX" parts (OpenDML). Sound pieces ignore frame borders, so the codec
 * side counts frames to know the time.
 */
import { checkSignal, Window, type ByteSource } from './source';
import { MediaError, type AudioBlock, type AudioKind, type AudioTrackInfo, type MediaInfo } from './types';

export interface AviAudioTrack extends AudioTrackInfo {
  /** Seconds of the film before the sound starts. */
  start: number;
  avgBytesPerSec: number;
  blockAlign: number;
}

export interface AviInfo extends MediaInfo {
  audio: AviAudioTrack[];
  /** "movi" lists: where the streams' pieces are. */
  movi: Array<{ from: number; to: number }>;
}

const fourcc = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

const FORMATS: Record<number, AudioKind> = { 0x2000: 'ac3', 0x0055: 'mp3', 0x0050: 'mp2', 0x0001: 'pcm', 0x2001: 'dts', 0x00ff: 'aac', 0x1610: 'aac', 0x706d: 'aac' };

/** Child chunks of a list held in memory: id, content start and end (pieces are padded to even sizes). */
function* chunks(b: Uint8Array, start: number, end: number): Generator<{ id: string; data: number; end: number; list?: string }> {
  for (let p = start; p + 8 <= end;) {
    const id = fourcc(b, p), size = u32(b, p + 4);
    const data = p + 8;
    yield { id, data, end: Math.min(end, data + size), list: id === 'LIST' || id === 'RIFF' ? fourcc(b, data) : undefined };
    p = data + size + (size & 1);
  }
}

/** Reads the stream list (only "hdrl" and the top-level chunk headers). */
export async function probeAvi(src: ByteSource): Promise<AviInfo> {
  const head = await src.read(0, 12);
  if (fourcc(head, 0) !== 'RIFF' || fourcc(head, 8) !== 'AVI ') throw new MediaError('unknownContainer');
  const audio: AviAudioTrack[] = [];
  const movi: Array<{ from: number; to: number }> = [];
  let duration: number | undefined;
  // Top level: RIFF 'AVI ' then RIFF 'AVIX' parts; inside each, LIST 'hdrl' (first part) and LIST 'movi'.
  for (let riff = 0; riff + 12 <= src.size;) {
    const h = await src.read(riff, 12);
    if (fourcc(h, 0) !== 'RIFF') break;
    const riffEnd = Math.min(src.size, riff + 8 + u32(h, 4));
    for (let p = riff + 12; p + 12 <= riffEnd;) {
      const c = await src.read(p, 12);
      const id = fourcc(c, 0), size = u32(c, 4);
      if (id === 'LIST' && fourcc(c, 8) === 'movi') movi.push({ from: p + 12, to: Math.min(riffEnd, p + 8 + size) });
      if (id === 'LIST' && fourcc(c, 8) === 'hdrl') {
        const b = await src.read(p + 12, Math.min(size - 4, 1 << 20));
        let stream = -1;
        for (const ch of chunks(b, 0, b.length)) {
          if (ch.id !== 'LIST' || ch.list !== 'strl') continue;
          stream++;
          let type = '', scale = 1, rate = 1, startUnits = 0, length = 0, name = '';
          let fmt: { tag: number; channels: number; sampleRate: number; avg: number; align: number; bits: number } | null = null;
          for (const s of chunks(b, ch.data + 4, ch.end)) {
            if (s.id === 'strh') {
              type = fourcc(b, s.data);
              scale = u32(b, s.data + 20) || 1; rate = u32(b, s.data + 24) || 1; startUnits = u32(b, s.data + 28); length = u32(b, s.data + 32);
            } else if (s.id === 'strf' && type === 'auds') {
              let tag = u16(b, s.data);
              // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID.
              if (tag === 0xfffe && s.end - s.data >= 26) tag = u16(b, s.data + 24);
              fmt = { tag, channels: u16(b, s.data + 2), sampleRate: u32(b, s.data + 4), avg: u32(b, s.data + 8), align: u16(b, s.data + 12), bits: u16(b, s.data + 14) };
            } else if (s.id === 'strn') {
              name = new TextDecoder().decode(b.subarray(s.data, s.end)).replace(/\0.*$/s, '').trim();
            }
          }
          if (type === 'vids' && length) duration = (length * scale) / rate;
          if (type === 'auds' && fmt) {
            audio.push({
              number: stream, codec: `0x${fmt.tag.toString(16).padStart(4, '0')}`, kind: FORMATS[fmt.tag] ?? 'other', lang: '', name, isDefault: audio.length === 0,
              sampleRate: fmt.sampleRate, channels: fmt.channels, start: (startUnits * scale) / rate, avgBytesPerSec: fmt.avg, blockAlign: fmt.align,
              ...(fmt.tag === 1 ? { bits: fmt.bits } : {}),
            });
          }
        }
      }
      p += 8 + size + (size & 1);
    }
    riff = riffEnd + ((riffEnd - riff) & 1);
  }
  if (!movi.length) throw new MediaError('damaged');
  return { container: 'avi', duration, tracks: [], audio, movi };
}

/** Reads one sound stream as it is stored, piece after piece, through every "movi" list. */
export async function readAviAudio(src: ByteSource, info: AviInfo, number: number, onBlock: AudioBlock, onProgress?: (share: number) => void, signal?: AbortSignal): Promise<void> {
  if (!info.audio.some((t) => t.number === number)) throw new MediaError('noAudio');
  const want = `${String(number).padStart(2, '0')}wb`;
  const total = info.movi.reduce((n, m) => n + m.to - m.from, 0);
  const w = new Window(src);
  let done = 0, lastReport = 0;
  for (const m of info.movi) {
    for (let p = m.from; p + 8 <= m.to;) {
      checkSignal(signal);
      if (!(await w.need(p, 8))) break;
      const h = w.view(p, 8);
      const id = fourcc(h, 0), size = u32(h, 4);
      if (id === 'LIST') { p += 12; continue; } // 'rec ' groups: their pieces follow
      if (id === want && size && (await w.need(p + 8, size))) await onBlock(undefined, [w.view(p + 8, size).slice()]);
      p += 8 + size + (size & 1);
      const share = (done + p - m.from) / total;
      if (onProgress && share - lastReport > 0.005) { lastReport = share; onProgress(share); }
    }
    done += m.to - m.from;
  }
  onProgress?.(1);
}
