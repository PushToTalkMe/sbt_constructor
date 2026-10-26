/**
 * Advanced SubStation Alpha (.ass) and the older SubStation Alpha (.ssa): the events become plain cues with SRT tags.
 * Styles, fonts and effects stay in the original file; positions ({\an8}) and italics survive.
 */
import type { Cue } from '../model/types';
import { assOverride, normalizeTags } from './tags';

/** ASS event text → subtitle text: "\N" breaks lines, overrides become tags, drawings and comments disappear. */
export function assToText(raw: string): string {
  let out = '';
  let drawing = false;
  for (let i = 0; i < raw.length;) {
    if (raw[i] === '{') {
      const end = raw.indexOf('}', i);
      if (end < 0) { if (!drawing) out += raw.slice(i); break; }
      const block = raw.slice(i, end + 1);
      // A block without "\" is a comment.
      if (block.includes('\\')) {
        const p = /\\p(\d+)/.exec(block);
        if (p) drawing = p[1] !== '0';
        out += assOverride(block.replace(/\\p\d+/g, ''));
      }
      i = end + 1;
    } else {
      const next = raw.indexOf('{', i);
      const stop = next < 0 ? raw.length : next;
      if (!drawing) out += raw.slice(i, stop);
      i = stop;
    }
  }
  const text = out.replace(/\\N/g, '\n').replace(/\\n/g, ' ').replace(/\\h/g, ' ');
  // One position for the whole subtitle, at its start.
  const pos = /\{\\an[1-9]\}/.exec(text)?.[0] ?? '';
  const lines = normalizeTags(text.replace(/\{\\an[1-9]\}/g, '')).split('\n').map((l) => l.replace(/[ \t]{2,}/g, ' ').trim()).filter(Boolean);
  const body = normalizeTags(lines.join('\n'));
  return body.replace(/<[^>]*>/g, '').trim() ? pos + body : '';
}

/** "0:01:02.50" → 62.5 */
export function parseAssTime(s: string): number {
  const m = /^\s*(\d+):(\d{1,2}):(\d{1,2})(?:[.,](\d+))?\s*$/.exec(s);
  if (!m) return NaN;
  const frac = m[4] ? Number(m[4]) / 10 ** m[4].length : 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
}

/** 62.5 → "0:01:02.50" (centiseconds, as ASS writes them) */
export function formatAssTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

/** Cues in time order, numbered from 1; the same text at the same time (layered effects) counts once. */
export function orderCues(list: ReadonlyArray<Omit<Cue, 'id'>>): Cue[] {
  const seen = new Set<string>();
  return list
    .filter((c) => c.text && Number.isFinite(c.start) && Number.isFinite(c.end))
    .map((c, i) => ({ ...c, i }))
    .sort((a, b) => a.start - b.start || a.i - b.i)
    .filter((c) => {
      const key = `${c.start}|${c.end}|${c.text}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((c, n) => ({ id: n + 1, start: c.start, end: Math.max(c.end, c.start), text: c.text }));
}

/** Reads the [Events] of an .ass/.ssa script. */
export function parseAss(text: string): Cue[] {
  const lines = text.replace(/^﻿/, '').split(/\r\n?|\n/);
  let inEvents = false;
  let format = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  const out: Array<Omit<Cue, 'id'>> = [];
  for (const line of lines) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line);
    if (section) { inEvents = section[1].trim().toLowerCase() === 'events'; continue; }
    if (!inEvents) continue;
    const field = /^\s*(\w+)\s*:\s?(.*)$/.exec(line);
    if (!field) continue;
    const kind = field[1].toLowerCase();
    if (kind === 'format') { format = field[2].split(',').map((f) => f.trim().toLowerCase()); continue; }
    if (kind !== 'dialogue') continue;
    // The text is the last field and may itself contain commas.
    const parts = field[2].split(',');
    const values = [...parts.slice(0, format.length - 1), parts.slice(format.length - 1).join(',')];
    const get = (name: string) => values[format.indexOf(name)] ?? '';
    out.push({ start: parseAssTime(get('start')), end: parseAssTime(get('end')), text: assToText(get('text')) });
  }
  return orderCues(out);
}

export const isAss = (fileName: string, text: string) => /\.(ass|ssa)$/i.test(fileName) || /^\s*\[Script Info\]/i.test(text.replace(/^﻿/, ''));
