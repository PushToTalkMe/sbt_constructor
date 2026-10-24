import { languageName } from '@core/encoding';
import { OfflinePacks } from '@features/offlineTranslator/OfflinePacks';
import { useProject } from '@features/project/store';
import { useLlm } from '@features/translate/providers';
import { hasBrowserTranslator } from '@platform/browserTranslator';
import { useI18n, useT } from '@shared/i18n';
import { Icon, Toggle } from '@shared/ui';
import s from '@features/translate/TranslateScreen.module.css';
import { useHoverSettings } from './engine';

/** The built-in translator (language packs) and the hover translation that uses it — on the "Translate" screen. */
export function HoverCard() {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const { enabled, setEnabled } = useHoverSettings();
  const model = useLlm((st) => st.model);
  const referenceLang = useProject((st) => st.tracks.find((x) => x.id === st.referenceId)?.lang);
  const browser = hasBrowserTranslator();
  return (
    <section className={s.card}>
      <div className={s.cardHead}>
        <Icon name="globe" />
        <h2 className={`${s.h} grow`}>{t('offline.title')}</h2>
      </div>
      <p className={s.lead}>{t('offline.hint')}</p>
      <OfflinePacks />
      <div className={s.hoverRow}>
        <div className="grow">
          <b>{t('hover.title')}</b>
          <p className={s.lead}>{t('hover.hint', { lang: languageName(referenceLang && referenceLang !== 'und' ? referenceLang : uiLang, uiLang) })}</p>
        </div>
        <Toggle checked={enabled} onChange={setEnabled} label={t('hover.title')} />
      </div>
      <ul className={s.engines}>
        <li><span className={browser ? s.ok : s.fail}><Icon name={browser ? 'checkCircle' : 'circle'} size={14} /></span>{t(browser ? 'hover.browserYes' : 'hover.browserNo')}</li>
        <li><span className={model ? s.ok : s.fail}><Icon name={model ? 'checkCircle' : 'circle'} size={14} /></span>{model ? t('hover.modelYes', { model }) : t('hover.modelNo')}</li>
      </ul>
    </section>
  );
}
