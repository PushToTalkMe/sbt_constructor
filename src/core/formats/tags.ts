/**
 * Helpers for the formatting marks subtitle text carries. Besides proper tags (<i>, <b>, <u>, <s>, <font color="…">)
 * files often have careless ones — "<\i>", "< /i >", "<I>", "<font color>" without a colour — ASS overrides copied into
 * SRT ("{\an8}", "{\i1}") and WebVTT marks (<c.yellow>, <v Bob>, <00:01.500>). None of it is visible text.
 */

/** Every formatting mark, careless forms included. Never spans lines. */
export const TAG_RE = /<\s*[\\/]?\s*(?:i|b|u|s|font|span|c|v|lang|ruby|rt)(?=[\s>.\\/])[^<>\n]*>|<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>|\{\\[^{}\n]*\}/gi;

export const stripTags = (text: string) => text.replace(TAG_RE, '');

/** Old SSA positions ("\a6") as numpad positions ("\an8"). */
const SSA_POSITION: Record<string, string> = { 1: '1', 2: '2', 3: '3', 5: '7', 6: '8', 7: '9', 9: '4', 10: '5', 11: '6' };

/**
 * ASS override block ("{\an8\i1}") → the SRT marks it means: position is kept (bottom centre is the default, so it is
 * left out), italics, bold, underline and strike-out become tags, effects players cannot show in SRT are dropped.
 */
export function assOverride(block: string): string {
  let out = '';
  for (const tag of block.slice(1, -1).split('\\').slice(1)) {
    const t = tag.trim();
    const pos = /^an([1-9])$/i.exec(t)?.[1] ?? SSA_POSITION[/^a(\d+)$/i.exec(t)?.[1] ?? ''];
    if (pos) { if (pos !== '2') out += `{\\an${pos}}`; continue; }
    // "\r" goes back to the plain style: whatever is open closes (closings of tags not open are dropped later).
    if (/^r/i.test(t)) { out += '</i></b></u></s>'; continue; }
    const style = /^([ibus])(\d*)$/i.exec(t);
    if (!style) continue;
    const name = style[1].toLowerCase(), value = style[2];
    // "\b700" is bold, "\b400" is not; "\i" alone goes back to the style's default (here: off).
    const on = value !== '' && value !== '0' && (name !== 'b' || Number(value) === 1 || Number(value) >= 600);
    out += on ? `<${name}>` : `</${name}>`;
  }
  return out;
}

/**
 * Careless marks written properly: "<\i>" / "< / I >" → "</i>", "{\i1}" → "<i>", "<font>" without a colour dropped,
 * WebVTT voice/class/time marks dropped, empty pairs removed. Opening and closing are then balanced.
 */
export function normalizeTags(text: string): string {
  let out = text
    .replace(/<\s*([\\/]?)\s*([ibus])\s*(\/?)\s*>/gi, (_, close: string, name: string, self: string) =>
      (self ? '' : `<${close ? '/' : ''}${name.toLowerCase()}>`))
    .replace(/<\s*([\\/]?)\s*font\b([^<>\n]*)>/gi, (tag: string, close: string, attrs: string) => {
      if (close) return /^<\/font>$/i.test(tag) ? tag : '</font>';
      // A colour players understand stays as written; "<font color>" or "<font>" says nothing.
      return /color\s*=\s*["']?\s*[#\w]/i.test(attrs) ? `<font${attrs}>` : '';
    })
    .replace(/<\s*[\\/]?\s*(?:span|c|v|lang|ruby|rt)(?=[\s>.\\/])[^<>\n]*>|<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>/gi, '')
    .replace(/\{\\[^{}\n]*\}/g, assOverride);
  // "<i></i>" left from a cleaned line.
  for (let before = ''; before !== out;) { before = out; out = out.replace(/<([ibus]|font)(?:\s[^<>]*)?>(\s*)<\/\1>/gi, '$2'); }
  return balanceTags(out);
}

/** Drops closing tags that were never opened and closes the ones left open. */
export function balanceTags(text: string): string {
  const open: string[] = [];
  let out = text.replace(/<(\/?)([ibus]|font)(\s[^<>]*)?>/gi, (tag, close: string, name: string) => {
    const n = name.toLowerCase();
    if (!close) { open.push(n); return tag; }
    const at = open.lastIndexOf(n);
    if (at < 0) return '';
    open.splice(at, 1);
    return tag;
  });
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

/** The lines of a text with their italics: an <i> opened on one line goes on to the next ones until it is closed. */
export function styledLines(text: string): Array<{ text: string; italic: boolean }> {
  let italic = false;
  return normalizeTags(text).split('\n').map((line) => {
    const startsItalic = italic;
    let opened = false;
    for (const m of line.matchAll(/<(\/?)i>/gi)) { italic = m[1] !== '/'; if (italic) opened = true; }
    return { text: stripTags(line), italic: startsItalic || opened };
  });
}

/**
 * Splits text into lines so that each line keeps its own italics: an <i> opened on the first line and
 * closed on the second becomes "<i>line 1</i>" + "<i>line 2</i>". Other tags are dropped from split lines.
 */
export function splitLinesKeepingItalics(text: string): string[] {
  return styledLines(text).map(({ text: line, italic }) => {
    const plain = line.trim();
    return plain && italic ? `<i>${plain}</i>` : plain;
  });
}

/** True for a line of a dialogue exchange ("- Hi." / RTL files often keep the dash at the end). */
export const isDialogueLine = (line: string) => {
  const p = stripTags(line).trim();
  return p.startsWith('-') || p.endsWith('-') || p.startsWith('–') || p.startsWith('—');
};
