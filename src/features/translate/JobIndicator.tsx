import { useT } from '@shared/i18n';
import { Button, Icon } from '@shared/ui';
import { cancelJob, useJob } from './jobs';
import s from './TranslateScreen.module.css';

/** Progress of the running translation, shown in the header on every screen. */
export function JobIndicator() {
  const t = useT();
  const { running, title, done, total } = useJob();
  if (!running) return null;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className={s.indicator} role="status" title={title}>
      <span className={s.spin}><Icon name="refresh" size={14} /></span>
      <span>{t('translate.progress', { done, total })}</span>
      <span className={s.bar}><span style={{ width: `${pct}%` }} /></span>
      <Button size="sm" variant="ghost" iconOnly icon="x" title={t('translate.stop')} aria-label={t('translate.stop')} onClick={cancelJob} />
    </div>
  );
}

/** The same progress as a card on the translation screen. */
export function JobCard() {
  const t = useT();
  const { running, title, done, total } = useJob();
  if (!running) return null;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <section className={`${s.card} ${s.job}`} role="status">
      <div className={s.row}>
        <span className={s.spin}><Icon name="refresh" /></span>
        <b className="grow">{title}</b>
        <span className="mono">{t('translate.progress', { done, total })}</span>
        <Button size="sm" icon="x" onClick={cancelJob}>{t('translate.stop')}</Button>
      </div>
      <div className={s.bar}><span style={{ width: `${pct}%` }} /></div>
      <span className={s.count}>{t('translate.keepWorking')}</span>
    </section>
  );
}
