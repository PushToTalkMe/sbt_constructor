import { useEffect, useMemo, useState } from 'react';
import { languageName, nativeLanguageName } from '@core/encoding';
import { directionKey, offlineLang } from '@core/translate/offlineCatalog';
import { useProject } from '@features/project/store';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon } from '@shared/ui';
import s from '@features/translate/TranslateScreen.module.css';
import { downloadModels, OFFLINE_LANGS, removeDirection, useOffline } from './engine';

const mb = (bytes: number) => Math.max(1, Math.round(bytes / 1e6));

/**
 * Language packs of the built-in translator: each language = its model to English and from English.
 * Languages of the current project come first.
 */
export function OfflinePacks() {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const { catalog, installed, error, refresh } = useOffline();
  const tracks = useProject((st) => st.tracks);
  const projectLangs = useMemo(() => tracks.map((x) => offlineLang(x.lang)), [tracks]);
  const [busy, setBusy] = useState<Record<string, number>>({});
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => { void refresh(); }, [refresh]);

  if (error && !catalog) {
    return (
      <div className={s.packsError}>
        <span className={s.fail}><Icon name="alertCircle" size={14} />{t('offline.catalogError', { error })}</span>
        <Button size="sm" onClick={() => void refresh()}>{t('offline.retry')}</Button>
      </div>
    );
  }
  if (!catalog) return <p className={s.count}>{t('common.loading')}</p>;

  const langs = OFFLINE_LANGS.filter((l) => l !== 'en').sort((a, b) => Number(projectLangs.includes(b)) - Number(projectLangs.includes(a)));
  const directions = (lang: string) => [catalog[directionKey(lang, 'en')], catalog[directionKey('en', lang)]].filter(Boolean);
  const size = (lang: string) => directions(lang).flatMap((m) => m.files).reduce((n, f) => n + f.size, 0);

  const download = async (lang: string) => {
    setFailed(null);
    setBusy((b) => ({ ...b, [lang]: 0 }));
    try {
      await downloadModels(directions(lang), (share) => setBusy((b) => ({ ...b, [lang]: share })));
    } catch (e) {
      setFailed(t('offline.downloadError', { lang: languageName(lang, uiLang), error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy((b) => { const next = { ...b }; delete next[lang]; return next; });
    }
  };
  const remove = async (lang: string) => {
    for (const m of directions(lang)) await removeDirection(directionKey(m.from, m.to));
  };

  return (
    <>
      <ul className={s.packs}>
        {langs.map((lang) => {
          const keys = directions(lang).map((m) => directionKey(m.from, m.to));
          const have = keys.filter((k) => installed.has(k)).length;
          const progress = busy[lang];
          return (
            <li key={lang} data-in-project={projectLangs.includes(lang) || undefined}>
              <span className={have === keys.length ? s.ok : s.dot} />
              <span className="grow ell">{nativeLanguageName(lang)} <span className="faint">· {languageName(lang, uiLang)}</span></span>
              {progress !== undefined ? (
                <span className={s.packBar}><span style={{ width: `${Math.round(progress * 100)}%` }} /></span>
              ) : have === keys.length ? (
                <>
                  <span className={s.count}>{t('offline.installed', { mb: mb(size(lang)) })}</span>
                  <Button size="sm" variant="ghost" iconOnly icon="trash" title={t('offline.remove')} aria-label={t('offline.remove')} onClick={() => void remove(lang)} />
                </>
              ) : (
                <Button size="sm" variant={projectLangs.includes(lang) ? 'soft' : 'ghost'} icon="download" onClick={() => void download(lang)}>
                  {have ? t('offline.finish') : t('offline.download', { mb: mb(size(lang)) })}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {failed && <p className={s.fail}><Icon name="alertCircle" size={14} />{failed}</p>}
    </>
  );
}
