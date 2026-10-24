/**
 * Building output files from the common grid: separate tracks with identical timings,
 * a merged SRT with all languages in one cue, and ASS with a style per language.
 */
import type { Unit } from '../align/pair';
import { isDialogueLine, stripTags } from '../formats/tags';
import type { Cue } from '../model/types';
import type { GridRow } from './grid';

export type MergedLook = 'stack' | 'split' | 'accent';

/** Text of one cell; several target cues in one row become one line each when that keeps it short. */
export function unitsText(units: readonly Unit[]): string {
  const blocks = units.map((u) => u.text.split('\n'));
  const total = blocks.reduce((s, b) => s + b.length, 0);
  return blocks
    .map((lines) => (total > 2 && lines.length > 1 && !lines.some(isDialogueLine) ? [lines.join(' ').replace(/<\/i> <i>/gi, ' ')] : lines))
    .flat()
    .join('\n');
}

/** Returns the text of a track in a row ('' when empty). Edits are applied by the caller. */
export type TextOf = (row: GridRow, trackId: string) => string;

/** One track on the common grid. Rows where the track has no text are skipped. */
export function trackCues(rows: readonly GridRow[], trackId: string, textOf: TextOf): Cue[] {
  const out: Cue[] = [];
  for (const row of rows) {
    const text = textOf(row, trackId).trim();
    if (text) out.push({ id: out.length + 1, start: row.start, end: row.end, text });
  }
  return out;
}

const YELLOW = '#ffe066';

/**
 * Merged cues for an SRT file. `order` lists track ids from top to bottom.
 * "split" puts the first track at the top of the frame ({\an8}, understood by VLC, MPC, mpv, PotPlayer…).
 */
export function mergedCues(rows: readonly GridRow[], order: readonly string[], look: MergedLook, textOf: TextOf): Cue[] {
  const out: Cue[] = [];
  const push = (row: GridRow, text: string) => { if (text.trim()) out.push({ id: out.length + 1, start: row.start, end: row.end, text }); };
  for (const row of rows) {
    const parts = order.map((id) => textOf(row, id).trim());
    if (look === 'split') {
      if (parts[0]) push(row, `{\\an8}${parts[0]}`);
      push(row, parts.slice(1).filter(Boolean).join('\n'));
    } else if (look === 'accent') {
      push(row, parts.map((p, i) => (i === 0 || !p ? p : p.split('\n').map((l) => `<font color="${YELLOW}">${l}</font>`).join('\n'))).filter(Boolean).join('\n'));
    } else {
      push(row, parts.filter(Boolean).join('\n'));
    }
  }
  return out;
}

// ---------------------------------------------------------------- ASS

const assTime = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, sec = Math.floor(cs / 100) % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const assText = (text: string) => text.replace(/<i>/gi, '{\\i1}').replace(/<\/i>/gi, '{\\i0}').replace(/<[^>]+>/g, '').replace(/\n/g, '\\N');
/** ASS colours are &HBBGGRR. */
const assColour = (hex: string) => `&H00${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`.toUpperCase();

/** ASS file: one style per track, the first track on top in the "split" look, others stacked at the bottom. */
export function toAss(rows: readonly GridRow[], order: readonly string[], look: MergedLook, textOf: TextOf, title = 'SubConstructor'): string {
  const colours = order.map((_, i) => (look === 'accent' && i > 0 ? YELLOW : '#ffffff'));
  const sizes = order.map((_, i) => (look === 'accent' && i > 0 ? 50 : 58));
  const styles = order.map((_, i) => {
    const top = look === 'split' && i === 0;
    return `Style: T${i + 1},Arial,${sizes[i]},${assColour(colours[i])},&H000000FF,&H00000000,&H7F000000,0,0,0,0,100,100,0,0,1,3,1,${top ? 8 : 2},60,60,${top ? 40 : 50},1`;
  });
  const events: string[] = [];
  for (const row of rows) {
    const parts = order.map((id) => textOf(row, id).trim());
    if (look === 'split') {
      if (parts[0]) events.push(`Dialogue: 0,${assTime(row.start)},${assTime(row.end)},T1,,0,0,0,,${assText(parts[0])}`);
      const rest = parts.slice(1).map((p, i) => (p ? `{\\rT${i + 2}}${assText(p)}` : '')).filter(Boolean);
      if (rest.length) events.push(`Dialogue: 0,${assTime(row.start)},${assTime(row.end)},T2,,0,0,0,,${rest.join('\\N')}`);
    } else {
      const text = parts.map((p, i) => (p ? `{\\rT${i + 1}}${assText(p)}` : '')).filter(Boolean).join('\\N');
      if (text) events.push(`Dialogue: 0,${assTime(row.start)},${assTime(row.end)},T1,,0,0,0,,${text}`);
    }
  }
  return [
    '[Script Info]', `Title: ${stripTags(title)}`, 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080', 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles, '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events, '',
  ].join('\r\n');
}
