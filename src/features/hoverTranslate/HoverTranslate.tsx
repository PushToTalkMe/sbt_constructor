import { useEffect, useRef, useState } from 'react';
import { isRtlLanguage, languageName } from '@core/encoding';
import { useProject } from '@features/project/store';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon } from '@shared/ui';
import { downloadFor, hoverTranslate, sameLanguage, useHoverSettings, type Engine, type HoverResult } from './engine';
import s from './HoverTranslate.module.css';

/** How long the mouse rests on a line before its translation replaces it (short: moving across lines does not flicker). */
const DELAY = 200;

/** Translation shown in place of a fragment. */
interface Overlay {
  rect: DOMRect;
  text: string;
  engine: Engine;
  fontSize: string;
  lineHeight: string;
  fontStyle: string;
}

/** Small note next to a fragment: loading, "download the models", progress, errors — or a translation after a download. */
type Note =
  | { kind: 'loading' }
  | { kind: 'needsDownload'; source: 'offline' | 'browser'; bytes?: number }
  | { kind: 'downloading'; share: number }
  | { kind: 'done'; text: string; engine: Engine }
  | { kind: 'none' }
  | { kind: 'error'; message: string };

interface Pill {
  rect: DOMRect;
  from: string;
  text: string;
  note: Note;
}

const ENGINE_LABEL: Record<Engine, 'hover.engine.offline' | 'hover.engine.browser' | 'hover.engine.model'> = {
  offline: 'hover.engine.offline', browser: 'hover.engine.browser', model: 'hover.engine.model',
};
const megabytes = (bytes = 0) => Math.max(1, Math.round(bytes / 1e6));
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Translation on hover for the whole app. Any element with `data-tr-text` and `data-tr-lang` (lines in the table,
 * the frame preview, the quality list, disputed places) shows its translation into the reference language in place
 * of its text while the mouse is on it. A click brings the original back — in the table it also opens the line for editing.
 */
export function HoverTranslate() {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  // Into the language of the reference track (the one everything is aligned to); the interface language without one.
  const referenceLang = useProject((st) => st.tracks.find((x) => x.id === st.referenceId)?.lang);
  const toLang = referenceLang && referenceLang !== 'und' ? referenceLang : uiLang;
  const enabled = useHoverSettings((st) => st.enabled);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [pill, setPill] = useState<Pill | null>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  /** Id of the current hover: answers for an earlier line are dropped. */
  const hoverId = useRef(0);
  /** A note that waits for a click (download, a running download, a result after it) stays when the mouse leaves. */
  const sticky = useRef(false);
  const closePill = useRef<() => void>(() => setPill(null));
  /** Changes when the note is closed: a download that finishes later does not write into a newer note. */
  const pillToken = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    /** Line under the mouse whose translation is shown or coming. */
    let current: HTMLElement | null = null;
    /** Line whose original the user asked for (clicked): not translated again until the mouse leaves it. */
    let revealed: HTMLElement | null = null;
    let overlayOn = false;
    let controller: AbortController | null = null;

    const clear = () => {
      clearTimeout(timer);
      controller?.abort();
      controller = null;
      current = null;
      overlayOn = false;
      hoverId.current++;
      setOverlay(null);
      if (!sticky.current) setPill(null);
    };
    const closeAll = () => { sticky.current = false; pillToken.current++; clear(); setPill(null); };
    closePill.current = closeAll;

    const fragmentAt = (target: Element | null) => {
      const el = target?.closest<HTMLElement>('[data-tr-text]') ?? null;
      if (!el || el.closest('textarea, input')) return null;
      const from = el.dataset.trLang ?? '';
      if (!from || from === 'und' || sameLanguage(from, toLang) || !el.dataset.trText?.trim()) return null;
      return { el, from };
    };

    const start = (el: HTMLElement, from: string) => {
      const id = ++hoverId.current;
      controller = new AbortController();
      const text = el.dataset.trText ?? '';
      const rect = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      // A small "translating…" mark only if the answer is not instant (first use loads the models).
      const slow = window.setTimeout(() => { if (hoverId.current === id && !sticky.current) setPill({ rect, from, text, note: { kind: 'loading' } }); }, 250);
      hoverTranslate(text, from, toLang, controller.signal).then(
        (result: HoverResult) => {
          clearTimeout(slow);
          if (hoverId.current !== id) return;
          if (result.kind === 'done') {
            overlayOn = true;
            setOverlay({ rect, text: result.text, engine: result.engine, fontSize: css.fontSize, lineHeight: css.lineHeight, fontStyle: css.fontStyle });
            if (!sticky.current) setPill(null);
          } else {
            sticky.current = result.kind === 'needsDownload';
            setPill({ rect, from, text, note: result });
          }
        },
        (error: unknown) => {
          clearTimeout(slow);
          if (hoverId.current !== id || controller?.signal.aborted) return;
          setPill({ rect, from, text, note: { kind: 'error', message: errorText(error) } });
        },
      );
    };

    const over = (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== 'mouse') return; // touch: a long press opens the menu instead
      if (sticky.current) return; // a download prompt or its progress is open: lines under the mouse wait
      const target = e.target instanceof Element ? e.target : null;
      if (target && pillRef.current?.contains(target)) return;
      const hit = fragmentAt(target);
      if (hit && hit.el === current) return;
      if (revealed && !(hit && hit.el === revealed)) revealed = null;
      clear();
      if (!hit || hit.el === revealed || sticky.current) return;
      current = hit.el;
      timer = window.setTimeout(() => start(hit.el, hit.from), DELAY);
    };
    const out = (e: PointerEvent) => {
      if (!e.relatedTarget) { revealed = null; clear(); } // left the window
    };
    // A click on a translated line: the original comes back; in the table the line opens for editing.
    const down = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && pillRef.current?.contains(target)) return;
      if (sticky.current) closeAll();
      if (!current || !overlayOn || !target || !current.contains(target) || e.button !== 0) return;
      const el = current;
      revealed = el;
      clear();
      if (el.closest('[data-key]')) {
        // After this click is handled (row selection), ask the cell to edit — as a double click would.
        setTimeout(() => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), 0);
      }
    };
    const away = () => { revealed = null; if (!sticky.current) clear(); else { setOverlay(null); overlayOn = false; } };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeAll(); };

    document.addEventListener('pointerover', over);
    document.addEventListener('pointerout', out);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    document.addEventListener('keydown', onKey);
    return () => {
      closeAll();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('pointerout', out);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
      document.removeEventListener('keydown', onKey);
    };
  }, [enabled, toLang]);

  const download = async () => {
    if (!pill || pill.note.kind !== 'needsDownload') return;
    const { from, text, note } = pill;
    const token = pillToken.current;
    const update = (next: Note) => setPill((cur) => (cur && pillToken.current === token ? { ...cur, note: next } : cur));
    update({ kind: 'downloading', share: 0 });
    try {
      await downloadFor(from, toLang, note.source, (share) => update({ kind: 'downloading', share }));
      const result = await hoverTranslate(text, from, toLang, new AbortController().signal);
      update(result.kind === 'done' ? result : { kind: 'none' });
    } catch (error) {
      update({ kind: 'error', message: errorText(error) });
    }
  };

  const toDir = isRtlLanguage(toLang) ? 'rtl' : 'ltr';
  const tag = toLang.split('-')[0].toUpperCase();

  return (
    <>
      {overlay && (
        <div
          className={s.overlay}
          dir={toDir}
          role="status"
          title={t(ENGINE_LABEL[overlay.engine])}
          // A little wider than the text box (the cell's own padding), so the tag fits without covering the next column.
          style={{ left: overlay.rect.left - 6, top: overlay.rect.top - 1, width: overlay.rect.width + 12, minHeight: overlay.rect.height + 2, fontSize: overlay.fontSize, lineHeight: overlay.lineHeight, fontStyle: overlay.fontStyle }}
        >
          {overlay.text.split('\n').map((l, i) => <span key={i}>{l}</span>)}
          <span className={s.tag} dir="ltr">→ {tag}</span>
        </div>
      )}
      {pill && <PillView pill={pill} pillRef={pillRef} toLang={toLang} uiLang={uiLang} onDownload={() => void download()} onClose={() => closePill.current()} />}
    </>
  );
}

function PillView({ pill, pillRef, toLang, uiLang, onDownload, onClose }: {
  pill: Pill;
  pillRef: React.RefObject<HTMLDivElement | null>;
  toLang: string;
  uiLang: string;
  onDownload: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { note, rect } = pill;
  // Below the line when there is room (it does not cover the line itself), otherwise above.
  const below = rect.bottom + 140 < window.innerHeight;
  const maxWidth = Math.min(420, window.innerWidth - 16);
  const center = Math.min(Math.max(rect.left + rect.width / 2, maxWidth / 2 + 8), window.innerWidth - maxWidth / 2 - 8);
  const style = { left: center, top: below ? rect.bottom + 4 : rect.top - 4, maxWidth, transform: `translate(-50%, ${below ? '0' : '-100%'})` };
  const from = languageName(pill.from, uiLang), to = languageName(toLang, uiLang);
  return (
    <div ref={pillRef} className={note.kind === 'loading' ? `${s.pill} ${s.quiet}` : s.pill} style={style} data-below={below || undefined} role="status">
      {note.kind === 'loading' && <span className={s.muted}><Icon name="globe" size={13} /> {t('hover.loading')}</span>}
      {note.kind !== 'loading' && (
        <div className={s.head}>
          <Icon name="globe" size={13} />
          <span>{from} → {to}</span>
          {note.kind === 'done' && <span className={s.engine}>{t(ENGINE_LABEL[note.engine])}</span>}
          <button type="button" className={s.close} title={t('action.close')} aria-label={t('action.close')} onClick={onClose}><Icon name="x" size={13} /></button>
        </div>
      )}
      {note.kind === 'done' && <p className={s.text}>{note.text.split('\n').map((l, i) => <span key={i}>{l}</span>)}</p>}
      {note.kind === 'needsDownload' && (
        <div className={s.box}>
          <p>{note.source === 'offline' ? t('hover.needsModels', { from, to, mb: megabytes(note.bytes) }) : t('hover.needsPack', { lang: from })}</p>
          <Button size="sm" variant="primary" icon="download" onClick={onDownload}>
            {note.source === 'offline' ? t('hover.downloadModels', { mb: megabytes(note.bytes) }) : t('hover.download')}
          </Button>
        </div>
      )}
      {note.kind === 'downloading' && (
        <div className={s.box}>
          <p className={s.muted}>{t('hover.downloading', { n: Math.round(note.share * 100) })}</p>
          <span className={s.bar}><span style={{ width: `${Math.round(note.share * 100)}%` }} /></span>
        </div>
      )}
      {note.kind === 'none' && <p className={s.muted}>{t('hover.none')}</p>}
      {note.kind === 'error' && <p className={s.error}>{t('hover.error', { error: note.message })}</p>}
    </div>
  );
}
