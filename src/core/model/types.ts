/** Basic data model shared by the core and the UI. Times are in seconds. */

export interface Cue {
  /** Stable id inside its track (1-based number from the source file). */
  id: number;
  start: number;
  end: number;
  /** Text with "\n" between lines; may contain simple tags like <i>. */
  text: string;
}

export type Direction = 'ltr' | 'rtl';
export type SubtitleFormat = 'srt' | 'vtt' | 'ass';

export interface Track {
  id: string;
  fileName: string;
  format: SubtitleFormat;
  /** BCP-47-ish language code, e.g. "ru", "fa", "en". */
  lang: string;
  dir: Direction;
  encoding: string;
  /** 0…1 — how sure the encoding detector was. */
  encodingConfidence: number;
  /** Cues exactly as loaded from the file (never shifted). */
  cues: Cue[];
  /** Set for tracks made by a model instead of loaded from a file. */
  origin?: TrackOrigin;
}

export interface TrackOrigin {
  kind: 'translation';
  /** Track the text was translated from. */
  from: string;
  model: string;
}
