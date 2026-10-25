import { useState } from 'react';
import { HoverCard } from '@features/hoverTranslate/HoverCard';
import { AdvisorCard } from './AdvisorCard';
import { FilmNotesCard } from './FilmNotesCard';
import { GlossaryCard } from './GlossaryCard';
import { JobCard } from './JobIndicator';
import { MissingCard } from './MissingCard';
import { ModelCard } from './ModelCard';
import { NewTrackCard } from './NewTrackCard';
import s from './TranslateScreen.module.css';

/**
 * Translation with a local model: the connection on the left; on the right what to translate
 * (missing lines, a whole new track) and the glossary of names that keeps them consistent.
 */
export function TranslateScreen() {
  const [newLang, setNewLang] = useState('');
  return (
    <div className={s.screen}>
      <div className={s.layout}>
        <div className={s.column}><ModelCard /><AdvisorCard /><HoverCard /></div>
        <div className={s.column}>
          <JobCard />
          <MissingCard />
          <NewTrackCard lang={newLang} onLang={setNewLang} />
          <FilmNotesCard />
          <GlossaryCard extraLang={newLang || undefined} />
        </div>
      </div>
    </div>
  );
}
