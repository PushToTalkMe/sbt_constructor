/**
 * A film as FFmpeg sees it (from `ffprobe -print_format json -show_format -show_streams`): the picture, the sound
 * tracks, how long and how big. Only what burning subtitles and reading sound need. Pure: no I/O.
 */

import { languageCode } from '../media/types';

export interface FilmVideo {
  /** Number among the file's video streams: FFmpeg's "0:v:N". */
  index: number;
  codec: string;
  /** Size of the picture as it is shown (a phone video turned on its side is already turned). */
  width: number;
  height: number;
  /** Pixel shape: 1 — square; DVD rips stretch narrow pixels wide (64:45 ≈ 1.42). */
  sar: number;
  fps: number;
  /** Bits per second of the picture alone, when the file says so. */
  bitrate?: number;
  bitDepth: number;
  /** High dynamic range: colours need converting for ordinary screens. */
  hdr: 'pq' | 'hlg' | null;
  /** Dolby Vision profile (5 has no ordinary fallback). */
  dolbyVision?: number;
  interlaced: boolean;
  /** 8-bit 4:2:0 H.264 plays everywhere: it can be copied into MP4 as is. */
  webReady: boolean;
}

export interface FilmAudio {
  /** Number among the file's sound streams: FFmpeg's "0:a:N". */
  index: number;
  codec: string;
  channels: number;
  layout?: string;
  /** Two-letter code ("ru", "en"); files write three letters ("rus"). */
  language?: string;
  title?: string;
  isDefault: boolean;
  bitrate?: number;
  /** A centre channel exists (5.1 and the like): the dialogue is there. */
  hasCentre: boolean;
}

export interface FilmInfo {
  /** Seconds. */
  duration: number;
  /** Bytes. */
  size: number;
  bitrate?: number;
  container: string;
  video: FilmVideo | null;
  audio: FilmAudio[];
}

interface ProbeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  pix_fmt?: string;
  bits_per_raw_sample?: string;
  color_transfer?: string;
  field_order?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  bit_rate?: string;
  channels?: number;
  channel_layout?: string;
  duration?: string;
  disposition?: { default?: number; attached_pic?: number };
  tags?: Record<string, string>;
  side_data_list?: Array<{ side_data_type?: string; rotation?: number; dv_profile?: number }>;
}

interface ProbeJson {
  format?: { duration?: string; size?: string; bit_rate?: string; format_name?: string };
  streams?: ProbeStream[];
}

const num = (v: string | number | undefined): number | undefined => {
  const n = typeof v === 'number' ? v : v === undefined ? NaN : parseFloat(v);
  return Number.isFinite(n) ? n : undefined;
};

/** "24000/1001" → 23.976; "0/0" → undefined. */
export function fraction(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const [a, b = '1'] = v.split(/[/:]/);
  const n = Number(a), d = Number(b);
  return n > 0 && d > 0 ? n / d : undefined;
}

/** Tags are written in any case ("language", "LANGUAGE"); MKVToolNix adds statistics like "BPS" / "BPS-eng". */
function tag(s: ProbeStream, ...names: string[]): string | undefined {
  const tags = s.tags ?? {};
  for (const name of names) {
    const key = Object.keys(tags).find((k) => k.toLowerCase() === name.toLowerCase());
    if (key && tags[key]?.trim()) return tags[key].trim();
  }
  return undefined;
}

function bitDepthOf(s: ProbeStream): number {
  const raw = num(s.bits_per_raw_sample);
  if (raw) return raw;
  const m = /p(\d{2})(?:le|be)?$|(\d{2})(?:le|be)$/.exec(s.pix_fmt ?? '');
  return m ? Number(m[1] ?? m[2]) : 8;
}

function rotationOf(s: ProbeStream): number {
  const fromSide = s.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation;
  const r = fromSide ?? num(tag(s, 'rotate')) ?? 0;
  return ((Math.round(r) % 360) + 360) % 360;
}

export function parseProbe(text: string): FilmInfo {
  const json = JSON.parse(text) as ProbeJson;
  const streams = json.streams ?? [];
  let videoCount = 0, audioCount = 0;
  let video: FilmVideo | null = null;
  const audio: FilmAudio[] = [];
  for (const s of streams) {
    if (s.codec_type === 'video') {
      const index = videoCount++;
      // Cover pictures (MP4 artwork) are "video" streams too.
      if (video || s.disposition?.attached_pic || !s.width || !s.height) continue;
      const rotation = rotationOf(s);
      const turned = rotation === 90 || rotation === 270;
      const transfer = s.color_transfer ?? '';
      const bitDepth = bitDepthOf(s);
      const pixFmt = s.pix_fmt ?? '';
      const codec = s.codec_name ?? '?';
      const sar = fraction(s.sample_aspect_ratio) ?? 1;
      video = {
        index,
        codec,
        width: turned ? s.height : s.width,
        height: turned ? s.width : s.height,
        sar: turned ? 1 / sar : sar,
        fps: fraction(s.avg_frame_rate) ?? fraction(s.r_frame_rate) ?? 25,
        bitrate: num(s.bit_rate) ?? num(tag(s, 'BPS', 'BPS-eng')),
        bitDepth,
        hdr: transfer === 'smpte2084' ? 'pq' : transfer === 'arib-std-b67' ? 'hlg' : null,
        dolbyVision: s.side_data_list?.find((d) => typeof d.dv_profile === 'number')?.dv_profile,
        interlaced: ['tt', 'bb', 'tb', 'bt'].includes(s.field_order ?? ''),
        webReady: codec === 'h264' && bitDepth === 8 && /^yuvj?420p$/.test(pixFmt) && !rotation,
      };
    } else if (s.codec_type === 'audio') {
      const layout = s.channel_layout;
      audio.push({
        index: audioCount++,
        codec: s.codec_name ?? '?',
        channels: s.channels ?? 2,
        layout,
        language: languageCode(tag(s, 'language') ?? '') || undefined,
        title: tag(s, 'title', 'handler_name')?.replace(/^(SoundHandler|Sound Media Handler)$/i, '') || undefined,
        isDefault: !!s.disposition?.default,
        bitrate: num(s.bit_rate) ?? num(tag(s, 'BPS', 'BPS-eng')),
        hasCentre: !!layout && /^(3\.0|3\.1|4\.0|4\.1|5\.0|5\.1|6\.0|6\.1|7\.0|7\.1)|FC/.test(layout) && !/^(3\.0\(back\)|4\.0\(quad\)|quad)/.test(layout),
      });
    }
  }
  const format = json.format ?? {};
  const duration = num(format.duration) ?? Math.max(0, ...streams.map((s) => num(s.duration) ?? 0));
  const size = num(format.size) ?? 0;
  const bitrate = num(format.bit_rate) ?? (duration ? (size * 8) / duration : undefined);
  // Picture bitrate not written (common in MKV): the whole file minus the sound.
  if (video && !video.bitrate && bitrate) {
    const sound = audio.reduce((sum, a) => sum + (a.bitrate ?? (a.channels > 2 ? 448_000 : 160_000)), 0);
    const rest = bitrate - sound;
    if (rest > bitrate * 0.3) video.bitrate = rest;
  }
  return { duration, size, bitrate, container: format.format_name ?? '', video, audio };
}

/** Sound formats a browser plays inside MP4 (copied as they are); everything else becomes AAC. */
export const isWebAudio = (a: FilmAudio) => a.codec === 'aac';

const baseLang = (l?: string) => (l ?? '').toLowerCase().split('-')[0];

/** The track to keep by default: the language of the film's own subtitles, else the default one, else the first. */
export function defaultAudio(audio: readonly FilmAudio[], preferLang?: string): FilmAudio | undefined {
  const want = baseLang(preferLang);
  return (want ? audio.find((a) => baseLang(a.language) === want) : undefined)
    ?? audio.find((a) => a.isDefault)
    ?? audio[0];
}
