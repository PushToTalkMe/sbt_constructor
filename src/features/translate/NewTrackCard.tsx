import { useState } from 'react';
import { LANGUAGE_OPTIONS, languageName, nativeLanguageName } from '@core/encoding';
import { MAX_TRACKS } from '@core/project';
import { useProject } from '@features/project/store';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon, uiClass } from '@shared/ui';
import { translateTrack, useJob } from './jobs';
import s from './TranslateScreen.module.css';

/** A whole new track in a language the project has no subtitles for. */
export function NewTrackCard({ lang, onLang }: { lang: string; onLang: (lang: string) => void }) {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const tracks = useProject((st) => st.tracks);
  const referenceId = useProject((st) => st.referenceId);
  const removed = useProject((st) => st.removed);
  const busy = useJob((st) => st.running);
  const [source, setSource] = useState('');

  const sourceId = tracks.some((x) => x.id === source) ? source : referenceId ?? tracks[0]?.id ?? '';
  const sourceTrack = tracks.find((x) => x.id === sourceId);
  const used = new Set(tracks.map((x) => x.lang));
  const options = LANGUAGE_OPTIONS.filter((code) => !used.has(code));
  const target = options.includes(lang) ? lang : options[0];
  const cues = sourceTrack ? sourceTrack.cues.length - (removed[sourceTrack.id]?.length ?? 0) : 0;
  const full = tracks.length >= MAX_TRACKS;

  return (
    <section className={s.card}>
      <div className={s.cardHead}><Icon name="globe" /><h2 className={s.h}>{t('translate.track.title')}</h2></div>
      <p className={s.lead}>{t('translate.track.hint')}</p>
      {!tracks.length ? <p className="muted">{t('translate.track.noFiles')}</p> : (
        <>
          <div className={s.fieldRow} style={{ gridTemplateColumns: '1fr 1fr' }}>
            <label className={s.field}>
              <span className={uiClass.label}>{t('translate.track.source')}</span>
              <select className={uiClass.select} value={sourceId} onChange={(e) => setSource(e.target.value)}>
                {tracks.map((tr) => <option key={tr.id} value={tr.id}>{languageName(tr.lang, uiLang)} · {tr.fileName}</option>)}
              </select>
            </label>
            <label className={s.field}>
              <span className={uiClass.label}>{t('translate.track.lang')}</span>
              <select className={uiClass.select} value={target} onChange={(e) => onLang(e.target.value)}>
                {options.map((code) => <option key={code} value={code}>{nativeLanguageName(code)} — {languageName(code, uiLang)}</option>)}
              </select>
            </label>
          </div>
          <div className={s.actions}>
            {full && <span className={s.count}>{t('translate.track.full', { max: MAX_TRACKS })}</span>}
            <Button variant="primary" icon="globe" disabled={full || busy || !cues || !target} onClick={() => void translateTrack(sourceId, target)}>
              {t('translate.track.run', { n: cues })}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
