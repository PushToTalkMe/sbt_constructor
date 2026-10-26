/**
 * A film's sound → the voice band's loudness, for timing by speech. AC-3 is read without decoding (its exponents);
 * PCM directly; everything else through the browser's own decoders (WebCodecs) — AAC, MP3, Opus, Vorbis, FLAC, and
 * E-AC-3 or DTS where the browser can. In 5.1 the centre channel (dialogue) is used.
 */
import { MediaError, readAudio, type AudioTrackInfo, type ByteSource, type Probed, type TimeRanges } from '../core/media';
import { Ac3Stream } from '../core/media/audio/ac3';
import { LevelBuilder, toMono } from '../core/media/audio/levels';
import { MpegStream } from '../core/media/audio/mp3';
import type { SpeechSignal } from '../core/sync/audioSync';

const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/** WebCodecs setup for a track; null for formats it has no name for. */
export function decoderConfig(t: AudioTrackInfo): AudioDecoderConfig | null {
  const base = { sampleRate: Math.round(t.sampleRate) || 48000, numberOfChannels: t.channels || 2 };
  switch (t.kind) {
    case 'aac': {
      let asc = t.config;
      if (!asc?.length) {
        // Old files carry no setup: the plain AAC-LC one from rate and channels.
        const sr = Math.max(0, AAC_RATES.indexOf(base.sampleRate));
        asc = new Uint8Array([(2 << 3) | (sr >> 1), ((sr & 1) << 7) | (base.numberOfChannels << 3)]);
      }
      let aot = asc[0] >> 3;
      if (aot === 31) aot = 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5));
      return { ...base, codec: `mp4a.40.${aot}`, description: asc };
    }
    case 'mp3': case 'mp2': return { ...base, codec: 'mp3' };
    case 'opus': return { ...base, codec: 'opus', ...(t.config?.length && t.config[0] === 0x4f ? { description: t.config } : {}) };
    case 'vorbis': return t.config ? { ...base, codec: 'vorbis', description: t.config } : null;
    case 'flac': return t.config ? { ...base, codec: 'flac', description: t.config } : null;
    case 'eac3': return { ...base, codec: 'ec-3' };
    case 'dts': return { ...base, codec: 'dtsc' };
    default: return null;
  }
}

/** Can this track be read here (AC-3 and PCM always, the rest when the browser decodes it)? */
export async function canRead(t: AudioTrackInfo): Promise<boolean> {
  if (t.kind === 'ac3' || (t.kind === 'pcm' && (t.bits === 16 || t.bits === undefined))) return true;
  const config = decoderConfig(t);
  if (!config || typeof AudioDecoder === 'undefined') return false;
  try { return !!(await AudioDecoder.isConfigSupported(config)).supported; } catch { return false; }
}

/** Typical frame length of a codec (for blocks that hold several frames). */
const frameSeconds = (t: AudioTrackInfo, rate: number) => (t.kind === 'aac' ? 1024 : t.kind === 'mp3' || t.kind === 'mp2' ? 1152 : t.kind === 'ac3' ? 1536 : 960) / rate;

const concat = (parts: Uint8Array[]) => {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** Reads the track's sound in `ranges` (or all of it) into voice-band levels. `onProgress` gets 0…1. */
export async function speechLevels(
  src: ByteSource, info: Probed, track: AudioTrackInfo, ranges: TimeRanges, duration: number, onProgress?: (share: number) => void, signal?: AbortSignal,
): Promise<SpeechSignal> {
  const levels = new LevelBuilder(duration);
  const avi = info.container === 'avi';
  const start = avi ? (track as AudioTrackInfo & { start?: number }).start ?? 0 : 0;

  if (track.kind === 'ac3') {
    const ac3 = new Ac3Stream((time, d, energy) => { if (energy !== null) levels.addEnergy(time, d, energy); });
    if (avi) ac3.startAt(start);
    await readAudio(src, info, track.number, ranges, (time, frames) => ac3.push(concat(frames), time), onProgress, signal);
    return levels.result();
  }

  if (track.kind === 'pcm') {
    const ch = track.channels || 2, rate = track.sampleRate || 48000;
    let at = start;
    await readAudio(src, info, track.number, ranges, (time, frames) => {
      const bytes = concat(frames);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const n = Math.floor(bytes.length / (2 * ch));
      const mono = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let c = 0; c < ch; c++) sum += view.getInt16((i * ch + c) * 2, !track.bigEndian);
        mono[i] = sum / ch / 32768;
      }
      levels.addPcm(time ?? at, mono, rate);
      at = (time ?? at) + n / rate;
    }, onProgress, signal);
    return levels.result();
  }

  const config = decoderConfig(track);
  if (!config || !(await canRead(track))) throw new MediaError('codec');
  let failure: unknown = null;
  const decoder = new AudioDecoder({
    output: (ad) => {
      try {
        const planes: Float32Array[] = [];
        // 5.1 and 7.1 come as L R C LFE …: the centre carries the dialogue.
        const wanted = ad.numberOfChannels >= 6 ? [2] : Array.from({ length: ad.numberOfChannels }, (_, i) => i);
        for (const c of wanted) {
          const plane = new Float32Array(ad.numberOfFrames);
          ad.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
          planes.push(plane);
        }
        levels.addPcm(ad.timestamp / 1e6, toMono(planes), ad.sampleRate);
      } finally {
        ad.close();
      }
    },
    error: (e) => { failure = e; },
  });
  decoder.configure(config);
  let last = -Infinity;
  const decode = async (time: number, data: Uint8Array) => {
    if (failure) throw failure;
    // The browser's decoders count output time from the first frame they get and do not notice a jump in the input
    // (the next part of a long film): at a jump the decoder starts anew.
    if (Number.isFinite(last) && (time - last > 1 || time < last - 0.1)) {
      await decoder.flush();
      decoder.reset();
      decoder.configure(config);
    }
    last = time;
    if (decoder.decodeQueueSize > 64) await new Promise((r) => decoder.addEventListener('dequeue', r, { once: true }));
    decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(time * 1e6), data }));
  };
  // A stream without times (AVI) is cut into frames first; MPEG audio is the usual case there.
  const mpeg = avi ? new MpegStream((time, frame) => decode(time, frame)) : null;
  mpeg?.startAt(start);
  try {
    await readAudio(src, info, track.number, ranges, async (time, frames) => {
      if (mpeg) { for (const f of frames) await mpeg.push(f); return; }
      const step = frameSeconds(track, config.sampleRate);
      for (const [k, f] of frames.entries()) await decode((time ?? 0) + k * step, f);
    }, onProgress, signal);
    await decoder.flush();
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
  if (failure) throw failure;
  return levels.result();
}

export { rangesFor } from '../core/media/audio/levels';
