import type { Cue, SubtitleFormat } from '../model/types';
import { parseSrt, serializeSrt } from './srt';
import { parseVtt, serializeVtt } from './vtt';

export { parseSrt, serializeSrt, parseVtt, serializeVtt };
export * from './time';

/** Guesses the format from the file name first, then from the content. */
export function detectFormat(fileName: string, text: string): SubtitleFormat {
  if (/\.vtt$/i.test(fileName) || /^﻿?WEBVTT/.test(text)) return 'vtt';
  return 'srt';
}

export function parseSubtitles(fileName: string, text: string): { format: SubtitleFormat; cues: Cue[] } {
  const format = detectFormat(fileName, text);
  return { format, cues: format === 'vtt' ? parseVtt(text) : parseSrt(text) };
}

export function serializeSubtitles(format: SubtitleFormat, cues: readonly Cue[]): string {
  return format === 'vtt' ? serializeVtt(cues) : serializeSrt(cues);
}
