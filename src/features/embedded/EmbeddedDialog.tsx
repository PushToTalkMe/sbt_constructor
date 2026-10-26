import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { encodeText, languageName } from '@core/encoding';
import { formatShortTime } from '@core/formats';
import { serializeSrt } from '@core/formats/srt';
import {
  blobSource, Cancelled, extractedFile, extractedName, extractSubtitles, MediaError, probeMedia,
  type EmbeddedTrack, type ExtractedTrack, type Probed,
} from '@core/media';
import { MAX_TRACKS } from '@core/project';
import { OCR_LANGUAGES, ocrLanguageOf, previewOf, recognizePictures, type OcrStage } from '@features/ocr/ocr';
import { useProject } from '@features/project/store';
import { saveFiles } from '@platform/files';
import { translate, useI18n, useT, type MessageKey } from '@shared/i18n';
import { Button, Chip, Icon, uiClass } from '@shared/ui';
import s from './EmbeddedDialog.module.css';

/**
 * The video whose built-in subtitles are shown (opened from the files screen or the watch screen), or a subtitle file
 * of pictures (.sup; a DVD .sub with its .idx).
 */
export const useEmbedded = create<{ file: File | null; idx: File | null; show(file: File, idx?: File): void; close(): void }>((set) => ({
  file: null,
  idx: null,
  show: (file, idx) => set({ file, idx: idx ?? null }),
  close: () => set({ file: null, idx: null }),
}));

export function EmbeddedDialog() {
  const file = useEmbedded((st) => st.file);
  const idx = useEmbedded((st) => st.idx);
  if (!file) return null;
  return <Dialog key={`${file.name}|${file.size}|${file.lastModified}`} file={file} idx={idx} />;
}

/** Text recognition of one picture track: its language, how far it is, what went wrong. */
interface Recognition {
  lang: string;
  stage?: OcrStage;
  share?: number;
  error?: string;
  doubtful?: number;
  preview?: string | null;
  stop?: AbortController;
}

/** For effects: a stable function (useT gives a new one every render). */
const tx = (key: MessageKey, params?: Record<string, string | number>) => translate(useI18n.getState().lang, key, params);

const megabytes = (bytes: number) => (bytes > 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);

function formatLabel(tr: EmbeddedTrack): string {
  const known: Record<string, string> = { srt: 'SRT', ass: 'ASS', ssa: 'SSA', vtt: 'WebVTT', tx3g: 'MP4 Timed Text' };
  if (known[tr.kind]) return known[tr.kind];
  if (/PGS/.test(tr.codec)) return 'PGS';
  if (/VOBSUB/.test(tr.codec)) return 'VobSub';
  if (/DVB/.test(tr.codec)) return 'DVB';
  return tr.codec.replace(/^S_/, '');
}

type Took = { seconds: number; via: 'index' | 'scan' | 'table' };

/** Languages text can be recognized in, named in the interface language, alphabetically. */
function ocrChoices(uiLang: string): Array<{ code: string; name: string }> {
  return Object.keys(OCR_LANGUAGES)
    .map((code) => { const name = languageName(code, uiLang); return { code, name: name.charAt(0).toLocaleUpperCase(uiLang) + name.slice(1) }; })
    .sort((a, b) => a.name.localeCompare(b.name, uiLang));
}

/**
 * A picture track: what the first picture shows, the language to recognize, the button — then the progress, and
 * after it a reminder that recognized text wants a look.
 */
function OcrControls({ n, r, done, busy, onLang, onRun }: { n: number; r?: Recognition; done: boolean; busy: boolean; onLang(lang: string): void; onRun(): void }) {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const choices = useMemo(() => ocrChoices(uiLang), [uiLang]);
  if (!r) return null;
  const size = OCR_LANGUAGES[r.lang]?.mb;
  return (
    <span className={s.ocr} onClick={(e) => e.preventDefault()}>
      {r.preview && <img className={s.picture} src={r.preview} alt={t('ocr.previewAlt')} />}
      {r.stage ? (
        <span className={s.ocrRow}>
          <span className="grow">{r.stage === 'load' ? t('ocr.loading', { n: Math.round((r.share ?? 0) * 100) }) : t('ocr.reading', { n: Math.round((r.share ?? 0) * 100) })}</span>
          <Button size="sm" variant="ghost" onClick={() => r.stop?.abort()}>{t('embedded.stop')}</Button>
          <span className={s.bar}><span style={{ width: `${Math.round((r.share ?? 0) * 100)}%` }} /></span>
        </span>
      ) : (
        <span className={s.ocrRow}>
          <select className={uiClass.select} value={r.lang} disabled={busy} aria-label={t('ocr.language')} onChange={(e) => onLang(e.target.value)}>
            {choices.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
          <Button size="sm" variant={done ? 'ghost' : 'soft'} icon="spellcheck" disabled={busy} onClick={onRun} data-track={n}>
            {done ? t('ocr.again') : size ? t('ocr.runSize', { mb: size.toLocaleString(uiLang) }) : t('ocr.run')}
          </Button>
        </span>
      )}
      {!r.stage && !done && <small className="muted">{t('ocr.note')}</small>}
      {done && <small className="muted">{r.doubtful ? t('ocr.doneDoubtful', { n: r.doubtful }) : t('ocr.done')}</small>}
      {r.error && <small className={s.why}>{r.error}</small>}
    </span>
  );
}

/**
 * Subtitles inside a video, as MKVToolNix shows them: every subtitle track with its language, name and flags.
 * Text tracks are taken out at once (through the file's index when it has one), then saved as files or added
 * to the project — usually as the reference, the original the translations follow.
 */
function Dialog({ file, idx }: { file: File; idx: File | null }) {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const close = useEmbedded((st) => st.close);
  const projectTracks = useProject((st) => st.tracks);
  const projectReference = useProject((st) => st.tracks.find((x) => x.id === st.referenceId) ?? null);
  const src = useMemo(() => blobSource(file), [file]);
  const [info, setInfo] = useState<Probed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [got, setGot] = useState<Map<number, ExtractedTrack>>(new Map());
  const [ocr, setOcr] = useState<Map<number, Recognition>>(new Map());
  const patchOcr = (n: number, patch: Partial<Recognition>) => setOcr((cur) => new Map(cur).set(n, { ...(cur.get(n) ?? { lang: '' }), ...patch }));
  const [progress, setProgress] = useState<number | null>(null);
  const [took, setTook] = useState<Took | null>(null);
  const [chosen, setChosen] = useState<number[]>([]);
  const [reference, setReference] = useState<number | 'keep' | 'first'>('first');
  const [assAsSrt, setAssAsSrt] = useState(false);
  const [busy, setBusy] = useState(false);
  const stop = useRef<AbortController | null>(null);

  const read = useCallback(async (probed: Probed, mode: 'auto' | 'scan') => {
    const numbers = probed.tracks.filter((x) => !x.unreadable).map((x) => x.number);
    if (!numbers.length) return;
    stop.current?.abort();
    const ctl = new AbortController();
    stop.current = ctl;
    setProgress(0);
    const started = performance.now();
    let shown = 0;
    try {
      const out = await extractSubtitles(src, probed, numbers, (p) => {
        const now = performance.now();
        if (now - shown > 120 || p === 1) { shown = now; setProgress(p); }
      }, ctl.signal, mode);
      setGot(new Map(out.map((g) => [g.number, g])));
      setTook({ seconds: (performance.now() - started) / 1000, via: probed.container === 'mp4' ? 'table' : out[0]?.via ?? 'scan' });
      // One text track: nothing to choose.
      const withText = out.filter((g) => g.cues.length);
      setChosen((cur) => (cur.length ? cur : withText.length === 1 ? [withText[0].number] : []));
      // Picture tracks: a look at the first picture, and the language to recognize (the track's, else the interface's).
      for (const g of out) {
        if (!g.pictures?.length) continue;
        const tr = probed.tracks.find((x) => x.number === g.number);
        const lang = tr?.lang && ocrLanguageOf(tr.lang) ? tr.lang.split('-')[0] : useI18n.getState().lang;
        void previewOf(g.pictures).then((preview) => setOcr((cur) => new Map(cur).set(g.number, { ...(cur.get(g.number) ?? { lang }), preview })));
        setOcr((cur) => (cur.has(g.number) ? cur : new Map(cur).set(g.number, { lang })));
      }
    } catch (e) {
      if (!(e instanceof Cancelled)) setError(tx('embedded.error.read', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      if (stop.current === ctl) { stop.current = null; setProgress(null); }
    }
  }, [src]);

  useEffect(() => {
    let alive = true;
    (idx ? idx.text() : Promise.resolve(undefined)).then((idxText) => probeMedia(src, idxText)).then(
      (probed) => { if (alive) { setInfo(probed); void read(probed, 'auto'); } },
      (e) => {
        if (!alive) return;
        setError(e instanceof MediaError ? tx(`embedded.error.${e.code}` as MessageKey) : tx('embedded.error.read', { error: e instanceof Error ? e.message : String(e) }));
      },
    );
    return () => { alive = false; stop.current?.abort(); };
  }, [src, idx, read]);

  // Recognition running when the window closes stops; the pictures' previews are let go.
  const ocrRef = useRef(ocr);
  ocrRef.current = ocr;
  useEffect(() => () => {
    for (const r of ocrRef.current.values()) { r.stop?.abort(); if (r.preview) URL.revokeObjectURL(r.preview); }
  }, []);

  /** Recognizes the text of a picture track; the track then counts as text (it can be saved or added). */
  const recognize = async (n: number) => {
    const g = got.get(n), r = ocr.get(n);
    if (!g?.pictures || !r) return;
    const ctl = new AbortController();
    patchOcr(n, { stage: 'load', share: 0, error: undefined, stop: ctl });
    try {
      const result = await recognizePictures(g.pictures, r.lang, (stage, share) => patchOcr(n, { stage, share }), ctl.signal);
      setGot((cur) => new Map(cur).set(n, { ...g, cues: result.cues }));
      patchOcr(n, { stage: undefined, share: undefined, doubtful: result.doubtful, stop: undefined });
      if (result.cues.length) setChosen((cur) => (cur.includes(n) ? cur : [...cur, n]));
    } catch (e) {
      patchOcr(n, { stage: undefined, share: undefined, stop: undefined, error: ctl.signal.aborted ? undefined : tx('ocr.error', { error: e instanceof Error ? e.message : String(e) }) });
    }
  };
  const ocrBusy = [...ocr.values()].some((r) => r.stage);

  const byNumber = new Map(info?.tracks.map((x) => [x.number, x]) ?? []);
  const room = MAX_TRACKS - projectTracks.length;
  const reading = progress !== null;
  const chosenTracks = chosen.map((n) => byNumber.get(n)!).filter(Boolean);
  const refChoice = reference === 'first' ? (projectReference ? 'keep' : chosen[0] ?? 'keep') : reference;
  const toggle = (n: number) => setChosen((cur) => (cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n]));
  const langOf = (tr: EmbeddedTrack) => {
    const name = tr.lang ? languageName(tr.lang, uiLang) : t('embedded.noLang');
    return name.charAt(0).toLocaleUpperCase(uiLang) + name.slice(1);
  };

  const add = async () => {
    setBusy(true);
    try {
      const used = new Set(projectTracks.map((x) => x.fileName.toLowerCase()));
      const files = chosen.map((n) => {
        const name = extractedName(file.name, byNumber.get(n)!, 'srt', used);
        return { n, file: new File([encodeText(serializeSrt(got.get(n)!.cues), 'utf-8', true).bytes as BlobPart], name, { type: 'text/plain' }) };
      });
      const refName = refChoice !== 'keep' ? files.find((f) => f.n === refChoice)?.file.name : undefined;
      const st = useProject.getState();
      await st.addFiles(files.map((f) => f.file), { reference: refName });
      st.showToast(t('embedded.added', { n: files.length }));
      st.setTab('files');
      close();
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    const st = useProject.getState();
    try {
      const used = new Set<string>();
      const items = chosen.map((n) => {
        const { ext, text } = extractedFile(got.get(n)!, assAsSrt);
        return { name: extractedName(file.name, byNumber.get(n)!, ext, used), bytes: encodeText(text, 'utf-8', true).bytes, mime: ext === 'ass' ? 'text/x-ssa' : 'application/x-subrip' };
      });
      const result = await saveFiles(items, t('embedded.saveTitle'));
      if (result.kind === 'saved') st.showToast(result.where ? t('export.saved', { n: result.count, where: result.where }) : t('export.savedCount', { n: result.count }));
      if (result.kind === 'downloaded') st.showToast(t('embedded.downloaded', { n: result.count }));
    } catch (e) {
      st.notify(t('export.saveError', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const status = () => {
    if (error) return <div className={s.error} role="alert"><Icon name="alertCircle" /><span>{error}</span></div>;
    if (!info) return <div className={s.status}><Icon name="refresh" className="spin" />{t('embedded.probing')}</div>;
    if (!info.tracks.length) return <div className={s.status}><Icon name="alertCircle" />{t(info.container === 'avi' ? 'embedded.error.avi' : 'embedded.none')}</div>;
    if (reading) {
      return (
        <div className={s.reading}>
          <span className="grow">{t('embedded.reading', { n: Math.round(progress * 100) })}</span>
          <Button size="sm" variant="ghost" onClick={() => stop.current?.abort()}>{t('embedded.stop')}</Button>
          <div className={s.bar}><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
        </div>
      );
    }
    if (!took) return null;
    const seconds = Math.max(0.01, took.seconds).toLocaleString(uiLang, { maximumFractionDigits: took.seconds < 1 ? 2 : 1 });
    return (
      <div className={s.status}>
        <Icon name="checkCircle" />
        <span className="grow">{t(took.via === 'scan' ? 'embedded.viaScan' : took.via === 'index' ? 'embedded.viaIndex' : 'embedded.viaTable', { s: seconds })}</span>
        {took.via === 'index' && <Button size="sm" variant="ghost" title={t('embedded.rescanHint')} onClick={() => { setTook(null); void read(info, 'scan'); }}>{t('embedded.rescan')}</Button>}
      </div>
    );
  };

  const reason = (tr: EmbeddedTrack) => (tr.unreadable === 'format' ? t('embedded.unreadable.format', { codec: tr.codec }) : t(`embedded.unreadable.${tr.unreadable!}` as MessageKey));

  return (
    <div className={s.backdrop} onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) close(); }}>
      <div className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="embedded-title">
        <div className={s.head}>
          <Icon name="film" />
          <h2 id="embedded-title" className="grow">{t('embedded.title')}</h2>
          <Button variant="ghost" size="sm" iconOnly icon="x" aria-label={t('action.close')} disabled={busy} onClick={close} />
        </div>
        <div className={s.file}>
          <span className="ell" title={file.name}>{file.name}</span>
          <span className="faint">{[megabytes(file.size), info && ({ mp4: 'MP4', webm: 'WebM', sup: 'Blu-ray SUP', vobsub: 'DVD VobSub', avi: 'AVI', matroska: 'Matroska' } as const)[info.container], info?.duration && formatShortTime(info.duration)].filter(Boolean).join(' · ')}</span>
        </div>
        {status()}

        {info && info.tracks.length > 0 && (
          <div className={s.tracks}>
            {info.tracks.map((tr) => {
              const g = got.get(tr.number);
              const usable = !tr.unreadable && !!g?.cues.length;
              const first = g?.cues[0], last = g?.cues[g.cues.length - 1];
              return (
                <label key={tr.number} className={s.track} aria-disabled={!usable || undefined}>
                  <input type="checkbox" checked={chosen.includes(tr.number)} disabled={!usable || busy} onChange={() => toggle(tr.number)} />
                  <span className={s.code}>{tr.lang ? tr.lang.split('-')[0] : '?'}</span>
                  <span className={s.body}>
                    <b>{langOf(tr)}{tr.name && <span className={s.name}> · {tr.name}</span>}</b>
                    <span className={s.chips}>
                      <Chip>{formatLabel(tr)}</Chip>
                      {tr.isDefault && <Chip>{t('embedded.default')}</Chip>}
                      {tr.forced && <Chip tone="warn" title={t('embedded.forcedHint')}>{t('embedded.forced')}</Chip>}
                      {tr.hearingImpaired && <Chip title={t('embedded.sdhHint')}>{t('embedded.sdh')}</Chip>}
                      <span className="faint">#{tr.number}</span>
                    </span>
                    {tr.unreadable
                      ? <small className={s.why}>{reason(tr)}</small>
                      : g?.pictures && !g.cues.length
                        ? <small>{g.pictures.length ? t('ocr.pictures', { n: g.pictures.length }) : t('embedded.empty')}</small>
                        : g
                          ? <small>{g.cues.length ? t('embedded.lines', { n: g.cues.length, from: formatShortTime(first!.start), to: formatShortTime(last!.end) }) : t('embedded.empty')}</small>
                          : <small className="faint">{reading ? t('embedded.wait') : '—'}</small>}
                    {first && <span className={s.preview} dir="auto">{first.text.replace(/<[^>]*>|\{\\[^}]*\}/g, '').replace(/\s*\n\s*/g, ' / ')}</span>}
                    {g?.pictures && g.pictures.length > 0 && <OcrControls n={tr.number} r={ocr.get(tr.number)} done={g.cues.length > 0} busy={busy} onLang={(lang) => patchOcr(tr.number, { lang })} onRun={() => void recognize(tr.number)} />}
                  </span>
                </label>
              );
            })}
          </div>
        )}

        {chosen.length > 0 && (
          <div className={s.options}>
            <label className={s.field}>
              <span className={uiClass.label}>{t('embedded.reference')}</span>
              <select className={uiClass.select} value={String(refChoice)} disabled={busy} onChange={(e) => setReference(e.target.value === 'keep' ? 'keep' : Number(e.target.value))}>
                {projectReference && <option value="keep">{t('embedded.referenceKeep', { name: projectReference.fileName })}</option>}
                {chosenTracks.map((tr) => <option key={tr.number} value={tr.number}>{`${langOf(tr)}${tr.name ? ` · ${tr.name}` : ''} (#${tr.number})`}</option>)}
              </select>
              <small className="muted">{t('embedded.referenceNote')}</small>
            </label>
            {chosenTracks.some((tr) => tr.kind === 'ass' || tr.kind === 'ssa') && (
              <label className={s.check}>
                <input type="checkbox" checked={assAsSrt} onChange={() => setAssAsSrt((x) => !x)} />
                <span>{t('embedded.assAsSrt')}</span>
              </label>
            )}
            {chosen.length > room && <p className={s.warn}><Icon name="alert" size={14} />{room > 0 ? t('embedded.room', { n: room, max: MAX_TRACKS }) : t('embedded.full', { max: MAX_TRACKS })}</p>}
          </div>
        )}

        <div className={s.actions}>
          <span className="muted grow">{t('embedded.privacy')}</span>
          <Button variant="default" icon="download" disabled={!chosen.length || busy || reading || ocrBusy} onClick={() => void save()}>
            {t('embedded.save')}
          </Button>
          <Button variant="primary" icon="upload" disabled={!chosen.length || chosen.length > room || busy || reading || ocrBusy} onClick={() => void add()}>
            {chosen.length > 1 ? t('embedded.addN', { n: chosen.length }) : t('embedded.add')}
          </Button>
        </div>
      </div>
    </div>
  );
}
