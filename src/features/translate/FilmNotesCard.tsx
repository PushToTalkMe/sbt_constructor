import { useMemo, useState } from 'react';
import { estimateTokens } from '@core/translate/prompt';
import { useProject } from '@features/project/store';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon, uiClass } from '@shared/ui';
import { makeFilmNotes, notesParts, useJob } from './jobs';
import { useLlm, usesModelServer } from './providers';
import s from './TranslateScreen.module.css';

/**
 * Notes about the film for the model: who is who, their sex, who speaks to whom informally or formally, the setting,
 * terms. Added to every translation and meaning-check request; written by the model from the film or by hand.
 */
export function FilmNotesCard() {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const notes = useProject((st) => st.filmNotes);
  const setNotes = useProject((st) => st.setFilmNotes);
  const run = useProject((st) => st.run);
  const llm = useLlm();
  const jobBusy = useJob((st) => st.running);
  const model = usesModelServer(llm);
  const parts = useMemo(() => (run ? notesParts() : 0), [run]);
  // Writing them again replaces the notes: the previous ones can be brought back.
  const [previous, setPrevious] = useState<string | null>(null);

  const make = async () => {
    setPrevious(notes.trim() ? notes : null);
    await makeFilmNotes();
  };

  return (
    <section className={s.card}>
      <div className={s.cardHead}><Icon name="edit" /><h2 className={s.h}>{t('notes.title')}</h2></div>
      <p className={s.lead}>{t('notes.lead')}</p>
      <textarea className={`${uiClass.input} ${s.notes}`} rows={9} value={notes} placeholder={t('notes.placeholder')} spellCheck={false}
        onChange={(e) => setNotes(e.target.value)} />
      <div className={s.row}>
        <Button variant={notes.trim() ? 'soft' : 'primary'} icon="sparkles" disabled={!model || jobBusy || !parts} onClick={() => void make()}>
          {notes.trim() ? t('notes.remake') : t('notes.make')}
        </Button>
        {previous !== null && previous !== notes && !jobBusy && (
          <Button variant="ghost" icon="undo" onClick={() => { setNotes(previous); setPrevious(null); }}>{t('notes.restore')}</Button>
        )}
        {notes.trim() && <Button variant="ghost" icon="trash" onClick={() => { setPrevious(notes); setNotes(''); }}>{t('notes.clear')}</Button>}
        <span className="grow" />
        {notes.trim() && <span className={s.count}>{t('notes.size', { n: estimateTokens(notes).toLocaleString(lang) })}</span>}
      </div>
      <p className={s.note}><Icon name="cpu" size={14} />{model ? t('notes.howModel', { n: parts }) : t('notes.needModelHint')}</p>
    </section>
  );
}
