/**
 * Text of picture subtitles (Blu-ray PGS, DVD VobSub) by Tesseract (WebAssembly, tesseract.js) — on this device, in
 * background threads. The engine is part of the app; only the language data (1–3 MB) is downloaded once from
 * jsDelivr and kept by the browser. Pictures shown together are recognized as one image; the same picture once.
 */
import { createWorker, OEM, PSM, type Worker as Tesseract } from 'tesseract.js';
import coreUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import workerUrl from 'tesseract.js/dist/worker.min.js?url';
import { byMoment, inkImage, type InkImage, type PictureSub } from '@core/media/pictures';
import type { Cue } from '@core/model/types';

/** App language → Tesseract's language data (and its download, MB, where known). */
export const OCR_LANGUAGES: Record<string, { code: string; mb?: number }> = {
  ru: { code: 'rus', mb: 2.6 }, en: { code: 'eng', mb: 2.8 }, fa: { code: 'fas', mb: 0.4 }, uk: { code: 'ukr', mb: 2 },
  de: { code: 'deu', mb: 1.3 }, fr: { code: 'fra', mb: 0.7 }, es: { code: 'spa', mb: 2 }, it: { code: 'ita' }, pt: { code: 'por' },
  pl: { code: 'pol' }, tr: { code: 'tur' }, ar: { code: 'ara' }, he: { code: 'heb' }, nl: { code: 'nld' }, sv: { code: 'swe' },
  fi: { code: 'fin' }, cs: { code: 'ces' }, hu: { code: 'hun' }, ro: { code: 'ron' }, el: { code: 'ell' }, bg: { code: 'bul' },
  sr: { code: 'srp' }, hr: { code: 'hrv' }, da: { code: 'dan' }, no: { code: 'nor' }, zh: { code: 'chi_sim' }, ja: { code: 'jpn' },
  ko: { code: 'kor' }, vi: { code: 'vie' }, th: { code: 'tha' }, id: { code: 'ind' }, hi: { code: 'hin' }, kk: { code: 'kaz' },
  be: { code: 'bel' }, lt: { code: 'lit' }, lv: { code: 'lav' }, et: { code: 'est' }, ka: { code: 'kat' }, hy: { code: 'hye' },
};

export const ocrLanguageOf = (lang: string) => OCR_LANGUAGES[lang.split('-')[0]] ?? null;

export type OcrStage = 'load' | 'read';

export interface OcrResult {
  cues: Cue[];
  /** Lines the engine was not sure about (confidence below 60 %): worth a look. */
  doubtful: number;
}

const absolute = (url: string) => new URL(url, location.href).href;

/** Several engines at once on a desktop, one on a phone. */
const engineCount = () => Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1, /Android/i.test(navigator.userAgent) ? 1 : 4));

async function engine(code: string, onLoad?: (share: number) => void): Promise<Tesseract> {
  const worker = await createWorker(code, OEM.LSTM_ONLY, {
    workerPath: absolute(workerUrl),
    corePath: absolute(coreUrl),
    workerBlobURL: false,
    logger: (m: { status: string; progress: number }) => { if (/traineddata/.test(m.status)) onLoad?.(m.progress); },
  });
  // A subtitle is a block of one or two lines; spaces between words matter.
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' });
  return worker;
}

/** The image for the engine: DVD pictures are small — doubled, which Tesseract reads much better. */
async function png(ink: InkImage, frameHeight: number): Promise<Blob> {
  const scale = frameHeight && frameHeight <= 720 ? 2 : 1;
  const src = new OffscreenCanvas(ink.width, ink.height);
  src.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(ink.pixels), ink.width, ink.height), 0, 0);
  if (scale === 1) return src.convertToBlob({ type: 'image/png' });
  const out = new OffscreenCanvas(ink.width * scale, ink.height * scale);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, out.width, out.height);
  return out.convertToBlob({ type: 'image/png' });
}

const SCRIPT_CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** What the engine says, tidied: spaces, its usual slips, dialogue dashes. */
export function cleanOcrText(text: string, lang: string): string {
  const base = lang.split('-')[0];
  return text.split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((l) => {
      let s = l;
      // Chinese, Japanese, Korean: the engine puts spaces between characters.
      if (SCRIPT_CJK.test(s)) s = s.replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, '');
      // A vertical bar in Latin text is a capital I.
      if (['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'sv', 'fi', 'da', 'no', 'pl', 'cs', 'hu', 'ro', 'tr', 'hr', 'id', 'vi', 'lt', 'lv', 'et'].includes(base)) s = s.replace(/\|/g, 'I');
      // An ellipsis at the start often comes out with a low comma for its first dot.
      s = s.replace(/^[‚,]\.\./, '...');
      // Dialogue lines start with a plain dash.
      return s.replace(/^[–—]\s*/, '- ');
    })
    .join('\n');
}

/**
 * Recognizes the text of picture subtitles. `onProgress` gets the stage ('load' — the language data, 'read' — the
 * pictures) and its share; `signal` stops the work.
 */
export async function recognizePictures(pictures: readonly PictureSub[], lang: string, onProgress: (stage: OcrStage, share: number) => void, signal?: AbortSignal): Promise<OcrResult> {
  const language = ocrLanguageOf(lang);
  if (!language) throw new Error('language');
  const groups = byMoment(pictures);
  const keyOf = (g: PictureSub[]) => g.map((p) => `${p.key}@${p.x},${p.y}`).join('|');
  const unique = [...new Map(groups.map((g) => [keyOf(g), g])).entries()];
  const engines: Tesseract[] = [];
  const stopAll = () => { for (const e of engines) void e.terminate(); };
  signal?.addEventListener('abort', stopAll, { once: true });
  try {
    onProgress('load', 0);
    // The first engine downloads the language data; the others then find it stored.
    engines.push(await engine(language.code, (share) => onProgress('load', share)));
    const more = Math.min(engineCount() - 1, Math.floor(unique.length / 20));
    engines.push(...(await Promise.all(Array.from({ length: more }, () => engine(language.code)))));
    if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    onProgress('read', 0);
    const texts = new Map<string, { text: string; top: boolean; sure: boolean }>();
    let next = 0, done = 0;
    await Promise.all(engines.map(async (worker) => {
      while (next < unique.length && !signal?.aborted) {
        const [key, group] = unique[next++];
        const ink = inkImage(group);
        if (!ink) { texts.set(key, { text: '', top: false, sure: true }); continue; }
        const { data } = await worker.recognize(await png(ink, group[0].frameHeight));
        texts.set(key, { text: cleanOcrText(data.text, lang), top: ink.top, sure: data.confidence >= 60 });
        onProgress('read', ++done / unique.length);
      }
    }));
    if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    // Cues in time order; the same text shown again right away (repeated pictures) is one cue.
    const cues: Cue[] = [];
    let doubtful = 0;
    for (const g of groups) {
      const r = texts.get(keyOf(g));
      if (!r?.text) continue;
      const text = r.top ? `{\\an8}${r.text}` : r.text;
      const start = g[0].start, end = Math.max(...g.map((p) => p.end));
      const last = cues.at(-1);
      if (last && last.text === text && start - last.end <= 0.2) { last.end = Math.max(last.end, end); continue; }
      if (!r.sure) doubtful++;
      cues.push({ id: cues.length + 1, start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, text });
    }
    return { cues, doubtful };
  } finally {
    signal?.removeEventListener('abort', stopAll);
    stopAll();
  }
}

/** A small picture of the first subtitle (to see which language it is). */
export async function previewOf(pictures: readonly PictureSub[]): Promise<string | null> {
  const first = byMoment(pictures)[0];
  const ink = first && inkImage(first, 4);
  if (!ink) return null;
  const blob = await png(ink, 1080);
  return URL.createObjectURL(blob);
}
