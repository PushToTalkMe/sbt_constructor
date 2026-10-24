import type { Cue } from '../model/types';
import { formatSrtTime, parseTimestamp } from './time';

const ARROW_RE = /^\s*(\S+)\s*-->\s*(\S+)/;

/** Parses SubRip text. Tolerates missing numbers, extra blank lines and "." in times. */
export function parseSrt(text: string): Cue[] {
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues: Cue[] = [];
  let i = 0;
  while (i < lines.length) {
    const m = ARROW_RE.exec(lines[i]);
    if (!m) { i++; continue; }
    const start = parseTimestamp(m[1]);
    const end = parseTimestamp(m[2]);
    i++;
    const body: string[] = [];
    while (i < lines.length && lines[i].trim() !== '') {
      // A new timing line without a blank line in between starts the next cue.
      if (ARROW_RE.test(lines[i]) && body.length > 0 && /^\d+$/.test(body[body.length - 1].trim())) { body.pop(); break; }
      body.push(lines[i].trimEnd());
      i++;
    }
    if (Number.isFinite(start) && Number.isFinite(end)) {
      cues.push({ id: cues.length + 1, start, end: Math.max(end, start), text: body.join('\n') });
    }
  }
  return cues;
}

/**
 * Writes SubRip; numbering is regenerated, line breaks are CRLF (most compatible).
 * Empty lines inside a text are dropped: a blank line would end the cue early.
 */
export function serializeSrt(cues: readonly Cue[], eol = '\r\n'): string {
  return cues
    .map((c, n) => [String(n + 1), `${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}`, ...c.text.split('\n').filter((l) => l.trim())].join(eol))
    .join(eol + eol) + eol;
}
