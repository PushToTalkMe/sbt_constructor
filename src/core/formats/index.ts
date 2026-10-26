import type { Cue, SubtitleFormat } from '../model/types';
import { isAss, parseAss } from './ass';
import { parseSrt, serializeSrt } from './srt';
import { parseVtt, serializeVtt } from './vtt';

export { parseSrt, serializeSrt, parseVtt, serializeVtt, parseAss };
export * from './time';

/** Guesses the format from the file name first, then from the content. */
export function detectFormat(fileName: string, text: string): SubtitleFormat {
  if (/\.vtt$/i.test(fileName) || /^﻿?WEBVTT/.test(text)) return 'vtt';
  if (isAss(fileName, text)) return 'ass';
  return 'srt';
}

export function parseSubtitles(fileName: string, text: string): { format: SubtitleFormat; cues: Cue[] } {
  const format = detectFormat(fileName, text);
  return { format, cues: format === 'vtt' ? parseVtt(text) : format === 'ass' ? parseAss(text) : parseSrt(text) };
}

/** ASS is read, not written back: its cues are saved as SubRip. */
export function serializeSubtitles(format: SubtitleFormat, cues: readonly Cue[]): string {
  return format === 'vtt' ? serializeVtt(cues) : serializeSrt(cues);
}
