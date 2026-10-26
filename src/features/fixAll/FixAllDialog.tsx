import { useMemo, useState } from 'react';
import { checkQuality } from '@core/quality/check';
import { useRows, useTextOf } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { missingCount, proofCount, proofread, reviewableRows, reviewMeaning, translateAllMissing, useJob } from '@features/translate/jobs';
import { useLlm, usesModelServer } from '@features/translate/providers';
import { useT } from '@shared/i18n';
import { Button, Icon } from '@shared/ui';
import { create } from 'zustand';
import s from './FixAllDialog.module.css';

/** Open/closed state of the dialog (opened from the alignment and the quality screens). */
export const useFixAll = create<{ open: boolean; setOpen(open: boolean): void }>((set) => ({ open: false, setOpen: (open) => set({ open }) }));

/**
 * "Fix everything": the recommended choice in one go — translator ads out, disputed places resolved as suggested,
 * every automatic quality fix, and (with a local model) a meaning check of every line against the reference.
 * One undo step for the fixes; the meaning check is a second one.
 */
export function FixAllDialog() {
  const open = useFixAll((st) => st.open);
  if (!open) return null;
  return <Dialog />;
}

/**
 * After the fixes: missing lines translated, then the meaning check — one job after another, each its own undo step.
 * New text may be too long or too fast, so the automatic fixes run once more inside the same step.
 */
async function runJobs(proof: boolean, fill: boolean, review: boolean) {
  // Typos first: missing lines are then translated from a clean reference.
  if (proof && (await proofread(false))) useProject.getState().polishQuality();
  if (fill && (await translateAllMissing())) useProject.getState().polishQuality();
  if (review && (await reviewMeaning())) useProject.getState().polishQuality();
}

function Dialog() {
  const t = useT();
  const setOpen = useFixAll((st) => st.setOpen);
  const run = useProject((st) => st.run);
  const tracks = useProject((st) => st.tracks);
  const qa = useProject((st) => st.qa);
  const glossary = useProject((st) => st.glossary);
  const rows = useRows();
  const textOf = useTextOf();
  const llm = useLlm();
  const jobBusy = useJob((st) => st.running);
  const model = usesModelServer(llm);

  const counts = useMemo(() => {
    const tracksRun = run?.tracks ?? [];
    const adIds = tracksRun.flatMap((tr) => tr.causes.flatMap((c) => (c.kind === 'credits' ? c.cueIds.map((id) => [tr.trackId, id] as const) : [])));
    const cueText = (trackId: string, id: number) => tracks.find((x) => x.id === trackId)?.cues.find((c) => c.id === id)?.text ?? '';
    return {
      // What will be removed, so nobody has to take it on trust.
      ads: adIds.slice(0, 3).map(([trackId, id]) => cueText(trackId, id).replace(/<[^>]+>/g, '').replace(/\s*\n\s*/g, ' · ')),
      credits: adIds.length,
      disputes: tracksRun.reduce((n, tr) => n + tr.alignment.disputes.length, 0),
      fixes: run ? checkQuality({ rows, tracks, textOf, settings: qa, glossary }).filter((i) => i.fix).length : 0,
      missing: missingCount(),
      review: reviewableRows(),
      proof: proofCount(false),
    };
  }, [run, rows, tracks, textOf, qa, glossary]);

  // Missing lines: the built-in translator works without a server; another engine needs its server address.
  const builtin = llm.kind === 'builtin';
  const canTranslate = builtin || model;
  const [what, setWhat] = useState({ credits: true, disputes: true, quality: true, proof: model, missing: true, review: model });
  const [busy, setBusy] = useState(false);
  const toggle = (k: keyof typeof what) => setWhat((w) => ({ ...w, [k]: !w[k] }));
  const fill = what.missing && canTranslate && counts.missing > 0;
  const nothing = !((what.credits && counts.credits) || (what.disputes && counts.disputes) || (what.quality && counts.fixes) || fill || (what.review && model) || (what.proof && model));

  const go = async () => {
    setBusy(true);
    const st = useProject.getState();
    const report = await st.fixEverything({ credits: what.credits, disputes: what.disputes, quality: what.quality });
    setOpen(false);
    if (report.credits || report.disputes || report.fixes) st.showToast(t('fixAll.done', { credits: report.credits, disputes: report.disputes, fixes: report.fixes }));
    void runJobs(what.proof && model, fill, what.review && model);
  };

  const minutes = Math.max(1, Math.round((counts.review / 10) * 8 / 60));
  // About 6 s for a request of 25 lines.
  const proofMinutes = Math.max(1, Math.round((counts.proof / 25) * 6 / 60));
  const item = (k: keyof typeof what, title: string, note: string, n: number | null, disabled = false, examples: readonly string[] = []) => (
    <label className={s.item} aria-disabled={disabled || undefined}>
      <input type="checkbox" checked={what[k] && !disabled} disabled={disabled} onChange={() => toggle(k)} />
      <span className="grow">
        <b>{title}{n !== null && <span className={s.count}> · {n}</span>}</b>
        <small>{note}</small>
        {examples.length > 0 && (
          <span className={s.examples}>
            {examples.map((x, i) => <span key={i} dir="auto" title={x}>{x}</span>)}
            {n !== null && n > examples.length && <small>{t('fixAll.more', { n: n - examples.length })}</small>}
          </span>
        )}
      </span>
    </label>
  );

  return (
    <div className={s.backdrop} onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}>
      <div className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="fixall-title">
        <div className={s.head}>
          <Icon name="wand" />
          <h2 id="fixall-title" className="grow">{t('fixAll.title')}</h2>
          <Button variant="ghost" size="sm" iconOnly icon="x" aria-label={t('action.close')} disabled={busy} onClick={() => setOpen(false)} />
        </div>
        <p className={s.lead}>{t('fixAll.hint')}</p>
        <div className={s.items}>
          {item('credits', t('fixAll.credits'), t('fixAll.creditsNote'), counts.credits, false, counts.ads)}
          {item('disputes', t('fixAll.disputes'), t('fixAll.disputesNote'), counts.disputes)}
          {item('quality', t('fixAll.quality'), t('fixAll.qualityNote'), counts.fixes)}
          {item('proof', t('fixAll.proof'), model ? t('fixAll.proofNote', { min: proofMinutes, model: llm.model }) : t('fixAll.proofNoModel'), model ? counts.proof : null, !model || jobBusy)}
          {item('missing', t('fixAll.missing'),
            !canTranslate ? t('fixAll.missingNoEngine') : builtin ? t('fixAll.missingBuiltin') : t('fixAll.missingModel', { model: llm.model }),
            counts.missing, !canTranslate || jobBusy || !counts.missing)}
          {item('review', t('fixAll.review'), model ? t('fixAll.reviewNote', { n: counts.review, min: minutes, model: llm.model }) : t('fixAll.reviewNoModel'), model ? counts.review : null, !model || jobBusy)}
        </div>
        <div className={s.actions}>
          <span className={s.undo}><Icon name="undo" size={13} />{t('fixAll.undoHint')}</span>
          <div className="grow" />
          <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>{t('action.cancel')}</Button>
          <Button variant="primary" icon={busy ? 'refresh' : 'wand'} disabled={busy || nothing} onClick={() => void go()} className={busy ? 'spin-icon' : undefined}>
            {busy ? t('fixAll.working') : t('fixAll.go')}
          </Button>
        </div>
      </div>
    </div>
  );
}
