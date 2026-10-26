/** What a video file holds in the way of subtitles, and what comes out of it. */
import type { Cue } from '../model/types';
import type { PictureSub } from './pictures';

/** srt — SubRip text; ass/ssa — styled text; vtt — WebVTT; tx3g — MP4 timed text; image — pictures (Blu-ray PGS, DVD). */
export type EmbeddedKind = 'srt' | 'ass' | 'ssa' | 'vtt' | 'tx3g' | 'image' | 'other';

/** Why a track cannot be taken out as text. */
export type Unreadable = 'image' | 'encrypted' | 'compression' | 'format';

export interface EmbeddedTrack {
  /** Number of the track inside the file (Matroska TrackNumber, MP4 track_ID). */
  number: number;
  codec: string;
  kind: EmbeddedKind;
  unreadable?: Unreadable;
  /** Language as the file states it, two letters where known ("ru", "fa", "pt-BR"); "" when unknown. */
  lang: string;
  name: string;
  isDefault: boolean;
  forced: boolean;
  hearingImpaired: boolean;
  /** Pictures whose text can be recognized (Blu-ray PGS, DVD VobSub). */
  pictures?: 'pgs' | 'vobsub';
}

/** sup — a Blu-ray subtitle file; vobsub — a DVD .sub with its .idx. */
export type Container = 'matroska' | 'webm' | 'mp4' | 'avi' | 'sup' | 'vobsub';

/** aac, mp3, opus… are decoded by the browser (WebCodecs); ac3 is read without decoding; the rest depends on the browser. */
export type AudioKind = 'aac' | 'ac3' | 'eac3' | 'dts' | 'mp3' | 'mp2' | 'opus' | 'vorbis' | 'flac' | 'pcm' | 'other';

export interface AudioTrackInfo {
  number: number;
  codec: string;
  kind: AudioKind;
  lang: string;
  name: string;
  isDefault: boolean;
  sampleRate: number;
  channels: number;
  /** Decoder setup: AAC AudioSpecificConfig, Opus head, Vorbis or FLAC headers. */
  config?: Uint8Array;
  /** PCM: bits per sample and byte order. */
  bits?: number;
  bigEndian?: boolean;
}

export interface MediaInfo {
  container: Container;
  /** Seconds, when the file says. */
  duration?: number;
  /** Subtitle tracks only, in file order. */
  tracks: EmbeddedTrack[];
  /** Sound tracks, in file order. */
  audio: AudioTrackInfo[];
}

/**
 * Receives a track's sound as the file holds it: a block of frames with its time (seconds), or — for a stream
 * without times (AVI) — a piece of the stream with `time` undefined.
 */
export type AudioBlock = (time: number | undefined, frames: Uint8Array[]) => void | Promise<void>;

/** Parts of the film to read, seconds (empty: the whole film). */
export type TimeRanges = ReadonlyArray<readonly [number, number]>;

export interface ExtractedTrack {
  number: number;
  cues: Cue[];
  /** ASS/SSA: the full script with styles, to save the original as it was. */
  script?: string;
  /** Matroska: found through the file's index (fast) or by reading the whole file (sure). */
  via?: 'index' | 'scan';
  /** Picture subtitles: their text is yet to be recognized (cues stay empty until then). */
  pictures?: PictureSub[];
}

/** needIdx — a DVD .sub without its .idx (colours and times are there). */
export type MediaErrorCode = 'unknownContainer' | 'avi' | 'mpegTs' | 'damaged' | 'fragmented' | 'noAudio' | 'codec' | 'needIdx';

export class MediaError extends Error {
  constructor(readonly code: MediaErrorCode) { super(code); this.name = 'MediaError'; }
}

/** ISO 639-2 (three letters, as Matroska and MP4 write it) → the two-letter code the app uses. */
const ISO3: Record<string, string> = {
  rus: 'ru', eng: 'en', per: 'fa', fas: 'fa', ara: 'ar', ukr: 'uk', bel: 'be', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de',
  ita: 'it', por: 'pt', chi: 'zh', zho: 'zh', jpn: 'ja', kor: 'ko', tur: 'tr', pol: 'pl', dut: 'nl', nld: 'nl', cze: 'cs', ces: 'cs',
  slo: 'sk', slk: 'sk', swe: 'sv', nor: 'no', nob: 'nb', dan: 'da', fin: 'fi', gre: 'el', ell: 'el', heb: 'he', hin: 'hi', hun: 'hu',
  rum: 'ro', ron: 'ro', bul: 'bg', srp: 'sr', hrv: 'hr', slv: 'sl', est: 'et', lav: 'lv', lit: 'lt', vie: 'vi', tha: 'th', ind: 'id',
  may: 'ms', msa: 'ms', geo: 'ka', kat: 'ka', arm: 'hy', hye: 'hy', aze: 'az', kaz: 'kk', uzb: 'uz', urd: 'ur', ben: 'bn', tam: 'ta',
  tel: 'te', cat: 'ca', baq: 'eu', eus: 'eu', glg: 'gl', ice: 'is', isl: 'is', alb: 'sq', sqi: 'sq', mac: 'mk', mkd: 'mk', tgk: 'tg',
};

/** "rus" / "ru" / "pt-BR" → "ru" / "ru" / "pt-BR"; "und" and unknown codes → "". */
export function languageCode(code: string): string {
  const c = code.trim().replace(/_/g, '-');
  if (!c || /^(und|mul|zxx|mis|qaa)$/i.test(c)) return '';
  if (/^[a-z]{2}(-[A-Za-z0-9]+)*$/i.test(c)) { const [l, ...rest] = c.split('-'); return [l.toLowerCase(), ...rest].join('-'); }
  return ISO3[c.toLowerCase()] ?? '';
}
