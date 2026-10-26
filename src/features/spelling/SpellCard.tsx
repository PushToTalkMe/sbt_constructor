import { useEffect } from 'react';
import { languageName } from '@core/encoding';
import { isSpellable, SPOKEN_WRITING } from '@core/text/spelling';
import { useProject } from '@features/project/store';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon } from '@shared/ui';
import { dictionaryFor } from './dictionaries';
import { downloadAndLoad, ensureDictionary, forgetDictionary, useSpelling } from './store';
import s from './SpellCard.module.css';

/** Spelling dictionaries of the project's languages: download once, then the check works offline. */
export function SpellCard() {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const tracks = useProject((st) => st.tracks);
  const status = useSpelling((st) => st.status);
  const progress = useSpelling((st) => st.progress);
  const error = useSpelling((st) => st.error);
  const langs = [...new Set(tracks.map((tr) => tr.lang.split('-')[0]))];
  const key = langs.join();
  // Dictionaries already on the device are loaded as soon as their language appears.
  useEffect(() => { for (const l of key.split(',')) if (l) void ensureDictionary(l); }, [key]);
  if (!langs.length) return null;
  const name = (l: string) => { const n = languageName(l, uiLang); return n.charAt(0).toLocaleUpperCase(uiLang) + n.slice(1); };

  return (
    <div className={s.card}>
      <div className={s.head}><Icon name="spellcheck" /><b>{t('spell.title')}</b></div>
      <p className="muted">{t('spell.hint')}</p>
      {langs.map((l) => {
        const dict = dictionaryFor(l);
        const st = status[l];
        return (
          <div key={l} className={s.lang}>
            <span className="grow ell">{name(l)}</span>
            {!isSpellable(l) || !dict
              ? <span className="faint" title={SPOKEN_WRITING.has(l) ? t('spell.spokenHint') : undefined}>{t(!isSpellable(l) ? 'spell.noSpaces' : SPOKEN_WRITING.has(l) ? 'spell.spoken' : 'spell.noDict')}</span>
              : st === 'ready'
                ? <>
                  <span className={s.ready}><Icon name="checkCircle" size={14} />{t('spell.ready')}</span>
                  <Button size="sm" variant="ghost" iconOnly icon="trash" title={t('spell.remove')} aria-label={t('spell.remove')} onClick={() => void forgetDictionary(l)} />
                </>
                : st === 'downloading'
                  ? <span className="faint">{t('spell.downloading', { n: Math.round((progress[l] ?? 0) * 100) })}</span>
                  : st === 'loading'
                    ? <span className="faint"><Icon name="refresh" size={13} className="spin" /> {t('spell.loading')}</span>
                    : <Button size="sm" variant={st === 'error' ? 'default' : 'soft'} icon="download" title={st === 'error' ? error[l] : undefined}
                      onClick={() => void downloadAndLoad(l)}>
                      {st === 'error' ? t('spell.retry') : t('spell.download', { mb: dict.mb.toLocaleString(uiLang) })}
                    </Button>}
          </div>
        );
      })}
      <p className={s.note}><Icon name="shield" size={13} />{t('spell.privacy')}</p>
    </div>
  );
}
