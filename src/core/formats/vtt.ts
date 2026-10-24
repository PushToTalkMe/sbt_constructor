import type { Cue } from '../model/types';
import { formatVttTime, parseTimestamp } from './time';

/** Parses WebVTT: skips the header, NOTE/STYLE/REGION blocks and cue settings. */
export function parseVtt(text: string): Cue[] {
  const blocks = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [left, right = ''] = lines[at].split('-->');
    const start = parseTimestamp(left);
    const end = parseTimestamp(right.trim().split(/\s+/)[0] ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    cues.push({ id: cues.length + 1, start, end: Math.max(end, start), text: lines.slice(at + 1).join('\n').trimEnd() });
  }
  return cues;
}

export function serializeVtt(cues: readonly Cue[]): string {
  // A blank line would end the cue early, so empty lines inside the text are dropped.
  const body = cues.map((c) => `${formatVttTime(c.start)} --> ${formatVttTime(c.end)}\n${c.text.split('\n').filter((l) => l.trim()).join('\n')}`).join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}
