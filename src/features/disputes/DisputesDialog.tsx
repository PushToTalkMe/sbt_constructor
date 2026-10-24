import { useEffect, useMemo, useState } from 'react';
import type { Dispute, Resolution } from '@core/align/pair';
import { formatShortTime } from '@core/formats';
import { splitLinesKeepingItalics, stripTags } from '@core/formats/tags';
import type { Cue } from '@core/model/types';
import { Stage } from '@features/preview/Stage';
import { colorIndex } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { useT } from '@shared/i18n';
import { Button, Chip, Icon, LangBadge, Toggle } from '@shared/ui';
import s from './DisputesDialog.module.css';

interface Item {
  trackId: string;
  dispute: Dispute;
  cue: Cue;
}

const same = (a: Resolution, b: Resolution) => JSON.stringify(a) === JSON.stringify(b);

export function DisputesDialog() {
  const t = useT();
  const open = useProject((st) => st.disputesOpen);
  const run = useProject((st) => st.run);
  const tracks = useProject((st) => st.tracks);
  const referenceId = useProject((st) => st.referenceId);
  const look = useProject((st) => st.look);
  const running = useProject((st) => st.running);
  const { openDisputes, resolve } = useProject.getState();
  const [index, setIndex] = useState(0);
  const [choice, setChoice] = useState<Resolution | null>(null);
  const [similar, setSimilar] = useState(true);

  const items = useMemo<Item[]>(() => (run?.tracks ?? []).flatMap((tr) =>
    tr.alignment.disputes.map((d) => ({ trackId: tr.trackId, dispute: d, cue: tr.synced.find((c) => c.id === d.cueId)! })),
  ).sort((a, b) => a.dispute.time - b.dispute.time), [run]);
  const item = items[Math.min(index, items.length - 1)];
  const reference = tracks.find((x) => x.id === referenceId);
  const refCue = (id: number) => reference?.cues.find((c) => c.id === id);
  const track = tracks.find((x) => x.id === item?.trackId);

  useEffect(() => { setChoice(null); }, [item?.trackId, item?.dispute.cueId]);
  useEffect(() => { if (index >= items.length && items.length) setIndex(items.length - 1); }, [items.length, index]);

  const options: Array<{ res: Resolution; label: string; note?: string }> = [];
  if (item) {
    if (item.dispute.suggestion.kind === 'split') options.push({ res: item.dispute.suggestion, label: t('dispute.opt.split'), note: t('dispute.opt.splitNote') });
    for (const id of item.dispute.candidates) options.push({ res: { kind: 'whole', refId: id }, label: t('dispute.opt.whole', { id }), note: stripTags(refCue(id)?.text ?? '').replace(/\n/g, ' ') });
    options.push({ res: { kind: 'own' }, label: t('dispute.opt.own') }, { res: { kind: 'remove' }, label: t('dispute.opt.remove') });
  }

  const chosen = choice ?? item?.dispute.suggestion ?? null;
  const similarItems = item ? items.filter((x) => x !== item && x.dispute.kind === item.dispute.kind) : [];

  const apply = () => {
    if (!item || !chosen) return;
    const batch = [{ trackId: item.trackId, cueId: item.dispute.cueId, resolution: chosen }];
    if (similar && same(chosen, item.dispute.suggestion)) {
      for (const x of similarItems) batch.push({ trackId: x.trackId, cueId: x.dispute.cueId, resolution: x.dispute.suggestion });
    }
    void resolve(batch);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') openDisputes(false);
      else if (e.key === 'Enter' && !running) { e.preventDefault(); apply(); }
      else if (e.key === 'ArrowRight') setIndex((i) => Math.min(items.length - 1, i + 1));
      else if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
      else if (/^[1-9]$/.test(e.key) && options[Number(e.key) - 1]) setChoice(options[Number(e.key) - 1].res);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!open) return null;

  // Where each line of the disputed cue goes under the chosen option.
  const lines = item ? splitLinesKeepingItalics(item.cue.text) : [];
  const target = (refId: number): string[] => {
    if (!chosen) return [];
    if (chosen.kind === 'whole') return chosen.refId === refId ? lines : [];
    if (chosen.kind === 'split') return lines.filter((_, j) => chosen.refIds[j] === refId);
    return [];
  };
  const firstRef = item?.dispute.candidates[0];
  const previewRef = chosen?.kind === 'whole' ? chosen.refId : firstRef;

  return (
    <div className={s.overlay} onMouseDown={(e) => { if (e.target === e.currentTarget) openDisputes(false); }}>
      <div className={s.sheet} role="dialog" aria-modal="true" aria-label={t('dispute.title')}>
        <div className={s.head}>
          <b className={s.title}>{t('dispute.title')}</b>
          {items.length > 0 && (
            <span className={s.dots}>{items.slice(0, 24).map((x, i) => <i key={`${x.trackId}-${x.dispute.cueId}`} data-on={i === index || undefined} />)}</span>
          )}
          {items.length > 0 && <span className="muted">{t('dispute.counter', { i: Math.min(index, items.length - 1) + 1, n: items.length })}</span>}
          <div className="grow" />
          <Button variant="ghost" icon="x" onClick={() => openDisputes(false)}>{t('dispute.back')}</Button>
        </div>

        {!item || !reference || !track ? (
          <p className={s.none}><Icon name="checkCircle" size={20} />{t('dispute.none')}</p>
        ) : (
          <>
            <div className={s.card}>
              <div className={s.row}>
                <Chip tone="warn" icon={item.dispute.kind === 'split' ? 'scissors' : 'alert'}>
                  {item.dispute.kind === 'split' ? t('dispute.split') : t('dispute.between')}
                </Chip>
                <span className="mono muted">{formatShortTime(item.dispute.time)}</span>
                <LangBadge lang={track.lang} color={colorIndex(tracks, referenceId, track.id)} />
                <span className="mono faint">#{item.cue.id}</span>
              </div>
              <p className="muted">{item.dispute.kind === 'split' ? t('dispute.splitNote') : t('dispute.betweenNote')}</p>
              <div className={s.source} dir={track.dir} data-tr-lang={track.lang} data-tr-text={item.cue.text}>{lines.map((l, i) => <span key={i}>{stripTags(l)}</span>)}</div>
              <div className={s.pairs}>
                {item.dispute.candidates.map((id) => {
                  const ref = refCue(id);
                  const got = target(id);
                  return (
                    <div key={id} className={s.pair}>
                      <span className="mono faint">#{id}<br />{ref && formatShortTime(ref.start)}</span>
                      <div dir={reference.dir} data-tr-lang={reference.lang} data-tr-text={ref?.text ?? ''}>{stripTags(ref?.text ?? '').split('\n').map((l, i) => <span key={i}>{l}</span>)}</div>
                      <div dir={track.dir} className={got.length ? s.got : s.gotEmpty} data-tr-lang={track.lang} data-tr-text={got.join('\n')}>
                        {got.length ? got.map((l, i) => <span key={i}>{stripTags(l)}</span>) : '—'}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className={s.sideCol}>
              {previewRef !== undefined && (
                <Stage
                  look={look}
                  time={refCue(previewRef)?.start}
                  parts={[{ text: target(previewRef).join('\n'), dir: track.dir, lang: track.lang }, { text: refCue(previewRef)?.text ?? '', dir: reference.dir, lang: reference.lang }]}
                />
              )}
              <div className={s.options} role="radiogroup">
                {options.map((o, i) => (
                  <button key={i} type="button" role="radio" aria-checked={!!chosen && same(o.res, chosen)} className={s.option} onClick={() => setChoice(o.res)}>
                    <span className={s.radio} />
                    <span className="grow"><b>{o.label}</b>{i === 0 && same(o.res, item.dispute.suggestion) && <small className={s.rec}>{t('dispute.recommended')}</small>}{o.note && <small className="ell">{o.note}</small>}</span>
                    <kbd>{i + 1}</kbd>
                  </button>
                ))}
                {similarItems.length > 0 && (
                  <div className={s.similar}>
                    <Toggle checked={similar} onChange={setSimilar} label={t('dispute.similar')} />
                    <span><b>{t('dispute.similar')}</b><small>{t('dispute.similarNote', { n: similarItems.length })}</small></span>
                  </div>
                )}
              </div>
              <div className={s.row}>
                <Button variant="primary" size="lg" icon="check" className="grow" disabled={running} onClick={apply}>{t('action.apply')} <kbd>Enter</kbd></Button>
                <Button size="lg" onClick={() => setIndex((i) => (i + 1) % items.length)}>{t('action.skip')}</Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
