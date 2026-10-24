/** Turns the aligned project into the files the user downloads. Pure: no DOM, easy to test. */
import { encodeText } from '@core/encoding';
import { serializeSrt, serializeVtt } from '@core/formats';
import { mergedCues, toAss, trackCues, type MergedLook, type TextOf } from '@core/merge/export';
import type { GridRow } from '@core/merge/grid';
import type { Track } from '@core/model/types';
import { embedRtl, isVisualOrder, mapLines, usesVisualOrder } from '@core/text/layout';
import type { ExportFiles } from '@features/project/store';

export interface OutputFile {
  name: string;
  bytes: Uint8Array;
  mime: string;
  /** Characters replaced with "?" because the encoding lacks them. */
  unmappable: number;
  encoding: string;
}

export interface BuildOptions {
  rows: readonly GridRow[];
  tracks: readonly Track[];
  /** Track ids top to bottom. */
  order: readonly string[];
  look: MergedLook;
  files: ExportFiles;
  encoding: 'utf-8' | 'original';
  baseName: string;
  textOf: TextOf;
  /** Wrap right-to-left lines in direction marks (lines still typed in visual order are left alone). */
  rtlMarks?: boolean;
}

const safeName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'subtitles';

/** textOf that adds direction marks to the lines of right-to-left tracks. */
function withRtlMarks(o: BuildOptions): TextOf {
  const rtl = new Map(o.tracks.filter((t) => t.dir === 'rtl').map((t) => {
    const visual = usesVisualOrder(o.rows.flatMap((r) => o.textOf(r, t.id).split('\n')));
    return [t.id, visual] as const;
  }));
  if (!rtl.size) return o.textOf;
  return (row, id) => {
    const text = o.textOf(row, id);
    const visual = rtl.get(id);
    return visual === undefined ? text : mapLines(text, (l) => (isVisualOrder(l, visual) ? l : embedRtl(l)));
  };
}

export function buildFiles(o: BuildOptions): OutputFile[] {
  const byId = new Map(o.tracks.map((t) => [t.id, t]));
  const order = o.order.filter((id) => byId.has(id));
  const tag = order.map((id) => byId.get(id)!.lang.split('-')[0].toUpperCase()).join('-');
  const base = safeName(o.baseName);
  const textOf = o.rtlMarks ? withRtlMarks(o) : o.textOf;
  const out: OutputFile[] = [];
  const used = new Set<string>();
  /** Two tracks in one language would get the same file name: number the second one. */
  const unique = (name: string) => {
    let n = name, i = 2;
    while (used.has(n.toLowerCase())) n = name.replace(/(\.[^.]+)$/, `.${i++}$1`);
    used.add(n.toLowerCase());
    return n;
  };
  // Several scripts in one file only fit Unicode, so merged files are always UTF-8.
  const utf8 = (name: string, text: string, mime: string) => {
    const { bytes, unmappable } = encodeText(text, 'utf-8', true);
    out.push({ name: unique(name), bytes, mime, unmappable, encoding: 'utf-8' });
  };
  if (o.files.merged) utf8(`${base}.${tag}.srt`, serializeSrt(mergedCues(o.rows, order, o.look, textOf)), 'application/x-subrip');
  if (o.files.ass) utf8(`${base}.${tag}.ass`, toAss(o.rows, order, o.look, textOf, base), 'text/x-ssa');
  if (o.files.vtt) utf8(`${base}.${tag}.vtt`, serializeVtt(mergedCues(o.rows, order, o.look === 'split' ? 'stack' : o.look, textOf).map((c) => ({ ...c, text: c.text.replace(/<\/?font[^>]*>/g, '') }))), 'text/vtt');
  if (o.files.separate) {
    for (const id of order) {
      const track = byId.get(id)!;
      const text = serializeSrt(trackCues(o.rows, id, textOf));
      const encoding = o.encoding === 'original' && !track.encoding.startsWith('utf') ? track.encoding : 'utf-8';
      const { bytes, unmappable } = encodeText(text, encoding, encoding === 'utf-8');
      out.push({ name: unique(`${base}.${track.lang.split('-')[0].toUpperCase()}.srt`), bytes, mime: 'application/x-subrip', unmappable, encoding });
    }
  }
  return out;
}
