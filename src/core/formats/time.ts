/** Timestamp helpers for subtitle formats. */

const TIME_RE = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/;

/** "00:01:02,345" / "01:02.345" / "1:02:03.4" → seconds; NaN when not a timestamp. */
export function parseTimestamp(value: string): number {
  const m = TIME_RE.exec(value.trim());
  if (!m) return Number.NaN;
  const [, h, min, s, frac] = m;
  return (Number(h ?? 0) * 3600) + Number(min) * 60 + Number(s) + Number(frac.padEnd(3, '0')) / 1000;
}

function split(seconds: number): [number, number, number, number] {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60, ms % 1000];
}

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** 00:01:02,345 */
export function formatSrtTime(seconds: number): string {
  const [h, m, s, ms] = split(seconds);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

/** 00:01:02.345 */
export function formatVttTime(seconds: number): string {
  const [h, m, s, ms] = split(seconds);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`;
}

/** Editable form with milliseconds: 19:40,615 or 1:02:19,250 */
export function formatEditTime(seconds: number): string {
  const [h, m, s, ms] = split(seconds);
  return h ? `${h}:${pad(m)}:${pad(s)},${pad(ms, 3)}` : `${m}:${pad(s)},${pad(ms, 3)}`;
}

/** What a person types: "1:02:19,25", "19:40.6", "40,5", "85" → seconds; NaN when unreadable. */
export function parseEditTime(value: string): number {
  const m = /^\s*(?:(?:(\d+):)?(\d{1,2}):)?(\d{1,2}|\d+)(?:[,.](\d{1,3}))?\s*$/.exec(value);
  if (!m) return Number.NaN;
  const [, h, min, s, frac] = m;
  return Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + Number(s) + Number((frac ?? '0').padEnd(3, '0')) / 1000;
}

/** Short human form for the UI: 19:40,6 or 1:02:19,2 */
export function formatShortTime(seconds: number): string {
  const [h, m, s, ms] = split(seconds);
  const tenth = Math.floor(ms / 100);
  return h ? `${h}:${pad(m)}:${pad(s)},${tenth}` : `${m}:${pad(s)},${tenth}`;
}
