/**
 * Subtitles built into a video file, taken out as ordinary subtitle files — what mkvextract does, inside the app.
 * Matroska/WebM and MP4/MOV are read; AVI and MPEG-TS cannot hold text subtitles, which is said plainly.
 */
import { serializeSrt } from '../formats/srt';
import { probeAvi, readAviAudio, type AviInfo } from './avi';
import { extractMatroska, probeMatroska, readMatroskaAudio, type MkvInfo } from './matroska';
import { extractMp4, probeMp4, readMp4Audio, type Mp4Info } from './mp4';
import { isSup, pgsPictures, supSegments } from './pgs';
import { checkSignal, type ByteSource } from './source';
import { languageCode, MediaError, type AudioBlock, type EmbeddedTrack, type ExtractedTrack, type TimeRanges } from './types';
import { isVobSubSub, parseVobSubIdx, vobSubPictures, type VobSubIndex } from './vobsub';

export * from './types';
export type { PictureSub } from './pictures';
export { blobSource, bytesSource, Cancelled, type ByteSource } from './source';

/** A subtitle file of pictures on its own: Blu-ray .sup, or a DVD .sub with its .idx. */
export interface PictureFileInfo {
  container: 'sup' | 'vobsub';
  tracks: EmbeddedTrack[];
  audio: [];
  duration?: number;
  idx?: VobSubIndex;
}

export type Probed = MkvInfo | Mp4Info | AviInfo | PictureFileInfo;

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

const pictureTrack = (number: number, pictures: 'pgs' | 'vobsub', lang: string): EmbeddedTrack => ({
  number, codec: pictures === 'pgs' ? 'S_HDMV/PGS' : 'S_VOBSUB', kind: 'image', lang, name: '', isDefault: number === 1, forced: false, hearingImpaired: false, pictures,
});

/**
 * Which container the file is and which subtitle tracks it holds. Reads only the file's description.
 * `idx` — the text of the .idx file that goes with a DVD .sub.
 */
export async function probeMedia(src: ByteSource, idx?: string): Promise<Probed> {
  const head = await src.read(0, 400);
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return probeMatroska(src);
  if (head.length >= 8 && /^(ftyp|moov|mdat|free|wide|skip|pnot)$/.test(ascii(head, 4, 4))) return probeMp4(src);
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'AVI ') return probeAvi(src);
  if (isSup(head)) return { container: 'sup', tracks: [pictureTrack(1, 'pgs', '')], audio: [] };
  if (isVobSubSub(head)) {
    if (!idx) throw new MediaError('needIdx');
    const index = parseVobSubIdx(idx);
    return { container: 'vobsub', idx: index, audio: [], tracks: index.tracks.map((t) => pictureTrack(t.index + 1, 'vobsub', languageCode(t.lang))) };
  }
  // MPEG transport stream: a sync byte every 188 bytes (Blu-ray .m2ts: 192, after a 4-byte prefix).
  if ((head[0] === 0x47 && head[188] === 0x47) || (head[4] === 0x47 && head[196] === 0x47)) throw new MediaError('mpegTs');
  throw new MediaError('unknownContainer');
}

/**
 * Takes the chosen tracks (by number) out of the file. Matroska: `scan` reads the whole file instead of trusting
 * its index (for a file whose index misses lines).
 */
export async function extractSubtitles(src: ByteSource, info: Probed, numbers: readonly number[], onProgress?: (share: number) => void, signal?: AbortSignal, mode: 'auto' | 'scan' = 'auto'): Promise<ExtractedTrack[]> {
  checkSignal(signal);
  if (info.container === 'avi') return [];
  if (info.container === 'sup' || info.container === 'vobsub') {
    // Subtitle files are small: read whole.
    const bytes = await src.read(0, src.size);
    onProgress?.(1);
    return numbers.map((n) => ({
      number: n, cues: [],
      pictures: info.container === 'sup' ? pgsPictures(supSegments(bytes)) : vobSubPictures(bytes, (info as PictureFileInfo).idx!, n - 1),
    }));
  }
  return info.container === 'mp4'
    ? extractMp4(src, info as Mp4Info, numbers, onProgress, signal)
    : extractMatroska(src, info as MkvInfo, numbers, onProgress, signal, mode);
}

/**
 * Reads a sound track as the file stores it: blocks with their time (Matroska, MP4 — only the `ranges` when given
 * and the file allows jumping there), or the whole stream piece by piece without times (AVI).
 */
export async function readAudio(src: ByteSource, info: Probed, number: number, ranges: TimeRanges, onBlock: AudioBlock, onProgress?: (share: number) => void, signal?: AbortSignal): Promise<void> {
  checkSignal(signal);
  if (info.container === 'avi') return readAviAudio(src, info as AviInfo, number, onBlock, onProgress, signal);
  if (info.container === 'mp4') return readMp4Audio(src, info as Mp4Info, number, ranges, onBlock, onProgress, signal);
  return readMatroskaAudio(src, info as MkvInfo, number, ranges, onBlock, onProgress, signal);
}

const SAFE_RE = /[\\/:*?"<>|\u0000-\u001f]+/g;

/**
 * File name for a taken-out track: "Film.ru.srt", "Film.en.Forced.srt"; the track number is added when two would
 * be the same. `used` collects the names given so far.
 */
export function extractedName(videoName: string, track: EmbeddedTrack, ext: string, used: Set<string>): string {
  const base = videoName.replace(/\.[^.]+$/, '') || 'subtitles';
  const name = track.name.replace(SAFE_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  const parts = [base, track.lang || 'und', ...(name && name.toLowerCase() !== track.lang ? [name] : []), ...(track.forced && !/forced/i.test(name) ? ['forced'] : [])];
  let out = `${parts.join('.')}.${ext}`;
  if (used.has(out.toLowerCase())) out = `${[...parts, `track${track.number}`].join('.')}.${ext}`;
  used.add(out.toLowerCase());
  return out;
}

/** The text of a file for a taken-out track: the ASS script as it was (unless SubRip is asked for), everything else as SubRip. */
export function extractedFile(got: ExtractedTrack, srtOnly = false): { ext: string; text: string } {
  return got.script && !srtOnly ? { ext: 'ass', text: got.script } : { ext: 'srt', text: serializeSrt(got.cues) };
}
