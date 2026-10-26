import { useEffect } from 'react';
import { videoToolsAvailable } from '@platform/videoTools';
import { useI18n, useT, type MessageKey } from '@shared/i18n';
import { Button, Icon, type IconName } from '@shared/ui';
import { formatBytes } from './format';
import { cancelVideoToolsInstall, checkVideoTools, installVideoTools, removeVideoTools, toolsReady, useVideoTools } from './tools';
import s from './video.module.css';

type Need = 'burn' | 'audio';

/** What FFmpeg opens, the item the user came for first. */
const BENEFITS: Array<{ key: string; icon: IconName; for?: Need }> = [
  { key: 'burn', icon: 'film', for: 'burn' },
  { key: 'remux', icon: 'layers', for: 'burn' },
  { key: 'audio', icon: 'wave', for: 'audio' },
  { key: 'gpu', icon: 'cpu' },
];

/** The download is about this size (the release build; the spare mirror is smaller). */
const DOWNLOAD_MB = 115;

/**
 * Offer to download and install FFmpeg, with what it gives. Shown where a feature needs it; nothing when FFmpeg is
 * already there and can do what is needed. `onReady` runs after a successful install.
 */
export function VideoToolsOffer({ need, onReady }: { need: Need; onReady?: () => void }) {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const { status, checking, installing, progress, error } = useVideoTools();
  useEffect(() => { void checkVideoTools(); }, []);

  if (!videoToolsAvailable) {
    return need === 'burn' ? <p className={s.note}><Icon name="alertCircle" size={14} />{t('video.desktopOnly')}</p> : null;
  }
  if (!status) {
    return checking ? <p className="muted">{t('video.checking')}</p> : (
      <p className={s.error}>
        <Icon name="alertCircle" size={14} /><span className="grow">{t('video.checkFailed')}</span>
        <Button size="sm" variant="ghost" onClick={() => void checkVideoTools(true)}>{t('spell.retry')}</Button>
      </p>
    );
  }
  if (toolsReady(status, need)) return null;

  const benefits = [...BENEFITS].sort((a, b) => Number(b.for === need) - Number(a.for === need));
  const install = async () => { if (await installVideoTools()) onReady?.(); };
  const share = progress?.total ? progress.done / progress.total : 0;
  const mb = (n: number) => formatBytes(n, lang, t);

  return (
    <section className={s.offer}>
      <div className={s.offerHead}>
        <span className={s.offerIcon}><Icon name="film" size={18} /></span>
        <div className="grow">
          <b>{t('video.offer.title')}</b>
          <p className="muted">{status.found && !status.subtitles ? t('video.offer.noLibass', { v: status.version ?? '' }) : t('video.offer.lead')}</p>
        </div>
      </div>
      <div className={s.offerLabel}>{t('video.offer.unlocks')}</div>
      <ul className={s.benefits}>
        {benefits.map((b) => (
          <li key={b.key} data-main={b.for === need || undefined}>
            <Icon name={b.icon} size={16} />
            <span><b>{t(`video.benefit.${b.key}` as MessageKey)}</b><small>{t(`video.benefit.${b.key}Note` as MessageKey)}</small></span>
          </li>
        ))}
      </ul>
      {status.canInstall ? (
        installing ? (
          <div className={s.progress}>
            <span className="grow">
              {progress?.stage === 'unpack' ? t('video.install.unpack')
                : progress?.stage === 'check' ? t('video.install.check')
                : progress?.total ? t('video.install.download', { done: mb(progress.done), total: mb(progress.total) })
                : t('video.install.start')}
            </span>
            {progress?.stage !== 'check' && <Button size="sm" variant="ghost" onClick={cancelVideoToolsInstall}>{t('video.install.cancel')}</Button>}
            <div className={s.bar}><span style={{ width: `${Math.round((progress?.stage === 'download' ? share : progress ? 1 : 0) * 100)}%` }} /></div>
          </div>
        ) : (
          <>
            <Button variant="primary" icon="download" onClick={() => void install()}>{t('video.install.button', { mb: DOWNLOAD_MB })}</Button>
            <small className="muted">{t('video.install.where')}</small>
          </>
        )
      ) : (
        <p className={s.note}><Icon name="alertCircle" size={14} />{t('video.install.manual')}</p>
      )}
      {error && <p className={s.error}><Icon name="alertCircle" size={14} />{t('video.install.error', { error: installError(error, t) })}</p>}
    </section>
  );
}

function installError(code: string, t: ReturnType<typeof useT>): string {
  if (code === 'checksum') return t('video.install.errChecksum');
  if (code === 'archive' || code === 'broken') return t('video.install.errBroken');
  if (code.startsWith('busy')) return t('video.install.errBusy');
  if (code.startsWith('download')) return t('video.install.errNetwork');
  return code;
}

/** One line about the FFmpeg in use, with "remove" for the app's own copy. */
export function VideoToolsLine() {
  const t = useT();
  const { status } = useVideoTools();
  if (!status?.found) return null;
  const gpu = status.encoders.find((e) => e !== 'x264');
  return (
    <div className={s.toolsLine}>
      <Icon name="checkCircle" size={14} />
      <span className="grow">
        {t(status.source === 'app' ? 'video.tools.app' : 'video.tools.system', { v: status.version ?? '' })}
        {gpu ? ` · ${t(`burn.encoder.${gpu}` as MessageKey)}` : ''}
      </span>
      {status.source === 'app' && <Button size="sm" variant="ghost" icon="trash" onClick={() => void removeVideoTools()}>{t('video.tools.remove')}</Button>}
    </div>
  );
}
