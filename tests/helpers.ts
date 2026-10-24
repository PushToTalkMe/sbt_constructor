import fs from 'node:fs';
import path from 'node:path';
import { decodeBytes, guessLanguage } from '../src/core/encoding';
import { parseSubtitles } from '../src/core/formats';
import type { Track } from '../src/core/model/types';

/**
 * Real-world sample: "How to Lose a Guy in 10 Days" — Russian (Windows-1251, time reference)
 * and Persian (Windows-1256, different release). Lives next to the project, not in git;
 * tests that need it are skipped when it is absent.
 */
export const FILM_DIR = path.resolve(__dirname, '../../How to Lose a Guy In 10 Days');
export const RU_FILE = path.join(FILM_DIR, 'Kak.Otdelatsya.Ot.Parnya.Za.10.Dney.2003.DUAL.BDRip.XviD.AC3.-HELLYWOOD.RUS.srt');
export const FA_FILE = path.join(FILM_DIR, 'How.To.Lose.A.Guy.In.10.Days.2003.720p.x264-sUN.300MBUNiTED.com.srt');
export const hasFilm = fs.existsSync(RU_FILE) && fs.existsSync(FA_FILE);

export function loadTrack(file: string, id = path.basename(file)): Track {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const decoded = decodeBytes(bytes);
  const { format, cues } = parseSubtitles(file, decoded.text);
  const { lang, dir } = guessLanguage(cues.map((c) => c.text).join('\n'));
  return { id, fileName: path.basename(file), format, lang, dir, encoding: decoded.encoding, encodingConfidence: decoded.confidence, cues };
}
