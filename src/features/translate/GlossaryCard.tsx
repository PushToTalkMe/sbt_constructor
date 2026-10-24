import { useState } from 'react';
import { isRtlLanguage, languageName } from '@core/encoding';
import { colorIndex } from '@features/project/selectors';
import { newId, useProject } from '@features/project/store';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon, LangBadge } from '@shared/ui';
import { findNames, suggestNames } from './glossaryTools';
import { useJob } from './jobs';
import s from './TranslateScreen.module.css';

/** Names and terms the model must write the same way every time; one row = one name in every language. */
export function GlossaryCard({ extraLang }: { extraLang?: string }) {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const tracks = useProject((st) => st.tracks);
  const referenceId = useProject((st) => st.referenceId);
  const glossary = useProject((st) => st.glossary);
  const { setGlossary, showToast, notify } = useProject.getState();
  const jobBusy = useJob((st) => st.running);
  const [asking, setAsking] = useState<string | null>(null);

  const langs = [...new Set([...tracks.map((x) => x.lang), ...(extraLang ? [extraLang] : [])])];
  const colorOf = (lang: string) => {
    const tr = tracks.find((x) => x.lang === lang);
    return tr ? colorIndex(tracks, referenceId, tr.id) : 4;
  };
  const setTerm = (id: string, lang: string, value: string) =>
    setGlossary(glossary.map((e) => (e.id === id ? { ...e, terms: { ...e.terms, [lang]: value } } : e)));

  const find = () => {
    const n = findNames();
    showToast(n ? t('translate.glossary.found', { n }) : t('translate.glossary.foundNone'));
  };
  const ask = async (lang: string) => {
    setAsking(lang);
    try {
      const n = await suggestNames(lang, AbortSignal.timeout(180_000));
      showToast(t('translate.glossary.suggested', { n }));
    } catch (error) {
      notify(t('translate.error', { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setAsking(null);
    }
  };

  return (
    <section className={s.card}>
      <div className={s.cardHead}><Icon name="star" /><h2 className={s.h}>{t('translate.glossary.title')}</h2></div>
      <p className={s.lead}>{t('translate.glossary.hint')}</p>
      <div className={s.glossaryWrap}>
        {glossary.length ? (
          <table className={s.glossary}>
            <thead>
              <tr>
                {langs.map((lang) => (
                  <th key={lang}>
                    <div>
                      <LangBadge lang={lang} color={colorOf(lang)} />
                      <span className="ell grow">{languageName(lang, uiLang)}</span>
                      {glossary.some((e) => !e.terms[lang]?.trim()) && (
                        <Button size="sm" variant="ghost" iconOnly icon="sparkles" title={t('translate.glossary.suggest')} aria-label={t('translate.glossary.suggest')}
                          disabled={!!asking || jobBusy} onClick={() => void ask(lang)} className={asking === lang ? s.spin : undefined} />
                      )}
                    </div>
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {glossary.map((e) => (
                <tr key={e.id}>
                  {langs.map((lang) => (
                    <td key={lang}>
                      <input value={e.terms[lang] ?? ''} dir={isRtlLanguage(lang) ? 'rtl' : 'ltr'} aria-label={languageName(lang, uiLang)}
                        onChange={(ev) => setTerm(e.id, lang, ev.target.value)} />
                    </td>
                  ))}
                  <td>
                    <Button size="sm" variant="ghost" iconOnly icon="x" title={t('translate.glossary.remove')} aria-label={t('translate.glossary.remove')}
                      onClick={() => setGlossary(glossary.filter((x) => x.id !== e.id))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className={s.empty}>{t('translate.glossary.empty')}</p>}
      </div>
      <div className={s.actions} style={{ justifyContent: 'flex-start' }}>
        <Button icon="wand" disabled={!tracks.length} onClick={find}>{t('translate.glossary.find')}</Button>
        <Button variant="ghost" icon="edit" disabled={!tracks.length} onClick={() => setGlossary([...glossary, { id: newId('g'), terms: {} }])}>{t('translate.glossary.add')}</Button>
        {glossary.length > 0 && <Button variant="ghost" icon="trash" onClick={() => setGlossary([])}>{t('translate.glossary.clear')}</Button>}
      </div>
    </section>
  );
}
