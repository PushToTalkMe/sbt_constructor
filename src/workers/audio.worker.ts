/// <reference lib="webworker" />
/**
 * Timing by sound off the main thread: reads the video's sound (straight from the file, nothing is copied), turns it
 * into voice-band levels and matches them with the subtitles. Progress and the result go back as messages.
 */
import { blobSource, Cancelled, MediaError, probeMedia } from '../core/media';
import { syncToSpeech, type SpeechSignal, type TimedLine } from '../core/sync/audioSync';
import { findCuts } from '../core/sync/cuts';
import { canRead, rangesFor, speechLevels } from './audioLevels';

type Request =
  | { id: number; type: 'probe'; file: File }
  | { id: number; type: 'sync'; file: File; track: number; lines: TimedLine[] }
  /** Another cut of the film: the whole film's sound is read, then the places where the shift changes are found. */
  | { id: number; type: 'cuts'; file: File; track: number; lines: TimedLine[] }
  /** Levels already measured elsewhere (FFmpeg in the Windows app): only the matching is left. */
  | { id: number; type: 'match'; levels: SpeechSignal; lines: TimedLine[] }
  | { id: number; type: 'matchCuts'; levels: SpeechSignal; lines: TimedLine[] }
  | { id: number; type: 'cancel' };

const running = new Map<number, AbortController>();
const post = (m: Record<string, unknown>) => self.postMessage(m);

/** The ordinary match first (its speed), then the pieces. */
function cutsOf(levels: SpeechSignal, lines: TimedLine[]) {
  const base = syncToSpeech(levels, lines);
  return base ? { base, cuts: findCuts(levels, lines, base) } : null;
}

async function handle(r: Exclude<Request, { type: 'cancel' }>): Promise<unknown> {
  if (r.type === 'match') return syncToSpeech(r.levels, r.lines);
  if (r.type === 'matchCuts') return cutsOf(r.levels, r.lines);
  const src = blobSource(r.file);
  const info = await probeMedia(src);
  if (r.type === 'probe') {
    const tracks = await Promise.all(info.audio.map(async (t, index) => ({
      number: t.number, index, codec: t.codec, kind: t.kind, lang: t.lang, name: t.name, isDefault: t.isDefault,
      channels: t.channels, sampleRate: t.sampleRate, readable: await canRead(t),
    })));
    return { container: info.container, duration: info.duration ?? null, tracks };
  }
  const track = info.audio.find((t) => t.number === r.track);
  if (!track) throw new MediaError('noAudio');
  const ctl = new AbortController();
  running.set(r.id, ctl);
  const duration = info.duration ?? Math.max(60, ...r.lines.map((l) => l.end)) + 120;
  // Cuts can be anywhere: the whole film is read for them (an ordinary match reads eight parts of a long one).
  const ranges = r.type === 'cuts' ? [] : rangesFor(duration);
  const levels = await speechLevels(src, info, track, ranges, duration, (share) => post({ id: r.id, type: 'progress', stage: 'read', share }), ctl.signal);
  post({ id: r.id, type: 'progress', stage: 'match', share: 1 });
  return r.type === 'cuts' ? cutsOf(levels, r.lines) : syncToSpeech(levels, r.lines);
}

self.onmessage = (e: MessageEvent<Request>) => {
  const r = e.data;
  if (r.type === 'cancel') { for (const c of running.values()) c.abort(); return; }
  handle(r).then(
    (result) => post({ id: r.id, type: 'result', result }),
    (error: unknown) => post({
      id: r.id, type: 'error',
      code: error instanceof MediaError ? error.code : error instanceof Cancelled ? 'cancelled' : 'failed',
      message: error instanceof Error ? error.message : String(error),
    }),
  ).finally(() => running.delete(r.id));
};
