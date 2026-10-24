import { useMemo, useState } from 'react';
import { languageName } from '@core/encoding';
import { colorIndex, useRows, useTextOf } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon, LangBadge, uiClass } from '@shared/ui';
import { planMissing, translateMissing, useJob } from './jobs';
import s from './TranslateScreen.module.css';

/** "Fill missing lines": rows where one language has no text while another one has a spoken line. */
export function MissingCard() {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const tracks = useProject((st) => st.tracks);
  const referenceId = useProject((st) => st.referenceId);
  const run = useProject((st) => st.run);
  const running = useProject((st) => st.running);
  const busy = useJob((st) => st.running);
  const rows = useRows();
  const textOf = useTextOf();
  const [source, setSource] = useState<string>('');
  const [skip, setSkip] = useState<Set<string>>(new Set());

  const sourceId = tracks.some((x) => x.id === source) ? source : referenceId ?? '';
  const sourceOrder = useMemo(() => [sourceId, ...tracks.map((x) => x.id).filter((id) => id !== sourceId)], [sourceId, tracks]);
  const counts = useMemo(
    () => new Map(tracks.map((tr) => [tr.id, planMissing(rows, tracks, textOf, new Set([tr.id]), sourceOrder).length])),
    [rows, tracks, textOf, sourceOrder],
  );
  const chosen = new Set(tracks.filter((tr) => !skip.has(tr.id) && counts.get(tr.id)).map((tr) => tr.id));
  const total = [...chosen].reduce((n, id) => n + (counts.get(id) ?? 0), 0);
  const toggle = (id: string) => setSkip((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  return (
    <section className={s.card}>
      <div className={s.cardHead}><Icon name="sparkles" /><h2 className={s.h}>{t('translate.missing.title')}</h2></div>
      <p className={s.lead}>{t('translate.missing.hint')}</p>
      {!run ? (
        <div className={s.row}>
          <span className="muted">{t('translate.missing.needRun')}</span>
          {tracks.length >= 2 && <Button size="sm" icon="wand" disabled={running} onClick={() => void useProject.getState().alignAll()}>{t('action.alignAll')}</Button>}
        </div>
      ) : (
        <>
          <div className={s.tracks}>
            {tracks.map((tr) => {
              const n = counts.get(tr.id) ?? 0;
              return (
                <label key={tr.id} className={s.trackRow} aria-disabled={!n}>
                  <input type="checkbox" checked={chosen.has(tr.id)} disabled={!n} onChange={() => toggle(tr.id)} />
                  <LangBadge lang={tr.lang} color={colorIndex(tracks, referenceId, tr.id)} />
                  <span className="ell grow" title={tr.fileName}>{languageName(tr.lang, uiLang)} · {tr.fileName}</span>
                  <span className={s.count}>{n ? t('translate.missing.count', { n }) : t('translate.missing.none')}</span>
                </label>
              );
            })}
          </div>
          <div className={s.actions}>
            <label className={s.row}>
              <span className={uiClass.label}>{t('translate.missing.from')}</span>
              <select className={uiClass.select} value={sourceId} onChange={(e) => setSource(e.target.value)}>
                {tracks.map((tr) => <option key={tr.id} value={tr.id}>{languageName(tr.lang, uiLang)}{tr.id === referenceId ? ` · ${t('align.reference')}` : ''}</option>)}
              </select>
            </label>
            <div className="grow" />
            <Button variant="primary" icon="sparkles" disabled={!total || busy} onClick={() => void translateMissing(chosen, sourceOrder)}>
              {t('translate.missing.run', { n: total })}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
