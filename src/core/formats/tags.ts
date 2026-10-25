/** Helpers for the simple tags subtitle text carries (<i>, <b>, <u>, <font>). */

export const TAG_RE = /<\/?(i|b|u|font)\b[^>]*>/gi;

export const stripTags = (text: string) => text.replace(TAG_RE, '');

/**
 * Splits text into lines so that each line keeps its own italics: an <i> opened on the first line and
 * closed on the second becomes "<i>line 1</i>" + "<i>line 2</i>". Other tags are dropped from split lines.
 */
export function splitLinesKeepingItalics(text: string): string[] {
  let italic = false;
  return text.split('\n').map((line) => {
    const startsItalic = italic;
    for (const m of line.matchAll(/<(\/?)i>/gi)) italic = m[1] !== '/';
    const plain = stripTags(line).trim();
    return plain && (startsItalic || /<i>/i.test(line)) ? `<i>${plain}</i>` : plain;
  });
}

/** True for a line of a dialogue exchange ("- Hi." / RTL files often keep the dash at the end). */
export const isDialogueLine = (line: string) => {
  const p = stripTags(line).trim();
  return p.startsWith('-') || p.endsWith('-') || p.startsWith('–') || p.startsWith('—');
};
