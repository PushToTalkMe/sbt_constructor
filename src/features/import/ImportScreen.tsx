import { useState, type DragEvent } from 'react';
import { KNOWN_ENCODINGS, LANGUAGE_OPTIONS, languageName, nativeLanguageName } from '@core/encoding';
import { MAX_TRACKS } from '@core/project';
import { colorIndex } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { useEmbedded } from '@features/embedded/EmbeddedDialog';
import { isProjectFile, openProject, PROJECT_EXT } from '@features/project/projectFile';
import { isVideoFile, VIDEO_ACCEPT } from '@features/watch/store';
import { pickFiles, SUBTITLE_ACCEPT } from '@platform/files';
import { translate, useI18n, useT } from '@shared/i18n';
import { Button, Chip, Icon, LangBadge, uiClass } from '@shared/ui';
import s from './ImportScreen.module.css';

/** Everything the drop zone takes: a project file opens, a video shows its built-in subtitles, the rest are subtitle files. */
const ACCEPT = `${SUBTITLE_ACCEPT},.${PROJECT_EXT},.mkv,.mka,.mks,.webm,.mp4,.m4v,.mov,.sup,.idx`;

/** A video, a Matroska file of subtitles only (.mks), or a Blu-ray subtitle file of pictures (.sup). */
const isMedia = (f: File) => isVideoFile(f) || /\.(mks|mka|sup)$/i.test(f.name);

const baseOf = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase();

/** A DVD .sub of pictures (an MPEG program stream), not a text .sub (MicroDVD, SubViewer). */
async function isPictureSub(f: File): Promise<boolean> {
  if (!/\.sub$/i.test(f.name)) return false;
  const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
  return head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0xba;
}

async function takeFiles(files: File[]) {
  const project = files.find(isProjectFile);
  if (project) { void openProject(project); return; }
  // DVD subtitles: the .sub with the .idx of the same name.
  const pictureSubs = (await Promise.all(files.map(async (f) => ((await isPictureSub(f)) ? f : null)))).filter((f): f is File => !!f);
  const idxFiles = files.filter((f) => /\.idx$/i.test(f.name));
  const dvd = pictureSubs[0];
  const video = files.find(isMedia);
  if (dvd) useEmbedded.getState().show(dvd, idxFiles.find((i) => baseOf(i.name) === baseOf(dvd.name)) ?? idxFiles[0]);
  else if (video) useEmbedded.getState().show(video);
  else if (idxFiles.length) useProject.getState().notify(translate(useI18n.getState().lang, 'files.idxAlone'));
  const subtitles = files.filter((f) => !isMedia(f) && !isProjectFile(f) && !pictureSubs.includes(f) && !idxFiles.includes(f));
  if (subtitles.length) void useProject.getState().addFiles(subtitles);
}

const duration = (sec: number) => {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = Math.floor(sec % 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`;
};

export function ImportScreen() {
  const t = useT();
  const uiLang = useI18n((st) => st.lang);
  const tracks = useProject((st) => st.tracks);
  const referenceId = useProject((st) => st.referenceId);
  const running = useProject((st) => st.running);
  const raw = useProject((st) => st.raw);
  const { removeTrack, setReference, setEncoding, setLang, alignAll } = useProject.getState();
  const [over, setOver] = useState(false);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void takeFiles(Array.from(e.dataTransfer.files));
  };
  const full = tracks.length >= MAX_TRACKS;

  return (
    <div className={s.screen}>
      <aside className={s.left}>
        <button
          type="button"
          className={s.drop}
          data-over={over || undefined}
          disabled={full}
          onClick={() => void pickFiles(ACCEPT).then(takeFiles)}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          <span className={s.dropIcon}><Icon name="upload" size={26} /></span>
          <b>{t('files.drop')}</b>
          <span className="muted">{t('files.pick')}</span>
          <span className={s.formats}>{t('files.formats')}</span>
        </button>
        <div className={s.card}>
          <div className={s.cardHead}><Icon name="film" /><b>{t('files.videoTitle')}</b></div>
          <p className="muted">{t('files.videoHint')}</p>
          <Button variant="soft" size="sm" icon="film" onClick={() => void pickFiles(VIDEO_ACCEPT, false).then(takeFiles)}>{t('files.videoPick')}</Button>
        </div>
        <div className={s.card}>
          <div className={s.cardHead}><Icon name="sparkles" /><b>{t('translate.title')}</b></div>
          <p className="muted">{t('translate.hint')}</p>
          <Button variant="soft" size="sm" icon="globe" onClick={() => useProject.getState().setTab('translate')} disabled={!tracks.length}>{t('tab.translate')}</Button>
        </div>
        <p className={s.privacy}><Icon name="shield" size={14} />{t('files.privacy')}</p>
      </aside>

      <section className={s.right}>
        <div>
          <h2 className={s.h}>{t('files.title')}</h2>
          <p className="muted">{t('files.hint', { max: MAX_TRACKS })}</p>
        </div>
        {tracks.length === 0 ? (
          <div className={s.empty}>
            <p>{t('files.empty')}</p>
            <Button variant="soft" size="sm" icon="folderOpen" onClick={() => void openProject()}>{t('files.openProject')}</Button>
          </div>
        ) : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>{t('files.col.file')}</th><th>{t('files.col.lang')}</th><th>{t('files.col.encoding')}</th>
                  <th>{t('files.col.cues')}</th><th>{t('files.col.duration')}</th><th>{t('files.col.role')}</th><th />
                </tr>
              </thead>
              <tbody>
                {tracks.map((tr) => {
                  const isRef = tr.id === referenceId;
                  const langs = LANGUAGE_OPTIONS.includes(tr.lang) ? LANGUAGE_OPTIONS : [tr.lang, ...LANGUAGE_OPTIONS];
                  const encodings = KNOWN_ENCODINGS.includes(tr.encoding) ? KNOWN_ENCODINGS : [tr.encoding, ...KNOWN_ENCODINGS];
                  return (
                    <tr key={tr.id}>
                      <td>
                        <div className={s.file}>
                          <Icon name={tr.origin ? 'sparkles' : 'file'} /><span className="ell" title={tr.fileName}>{tr.fileName}</span>
                          {tr.origin && <Chip tone="accent">{t('files.translated', { model: tr.origin.model })}</Chip>}
                        </div>
                      </td>
                      <td>
                        <div className={s.inline}>
                          <LangBadge lang={tr.lang} color={colorIndex(tracks, referenceId, tr.id)} />
                          <select className={uiClass.select} value={tr.lang} onChange={(e) => setLang(tr.id, e.target.value)} aria-label={t('files.col.lang')}>
                            {langs.map((code) => <option key={code} value={code}>{nativeLanguageName(code)} — {languageName(code, uiLang)}</option>)}
                          </select>
                          {tr.dir === 'rtl' && <Chip>RTL</Chip>}
                        </div>
                      </td>
                      <td>
                        <div className={s.inline}>
                          <select className={uiClass.select} value={tr.encoding} disabled={!raw[tr.id]} onChange={(e) => setEncoding(tr.id, e.target.value)} aria-label={t('files.col.encoding')}>
                            {encodings.map((enc) => <option key={enc} value={enc}>{enc}</option>)}
                          </select>
                          <span className="faint" title={t('files.confidence', { n: Math.round(tr.encodingConfidence * 100) })}>{Math.round(tr.encodingConfidence * 100)}%</span>
                        </div>
                      </td>
                      <td className="mono">{tr.cues.length.toLocaleString(uiLang)}</td>
                      <td className="mono">{duration(tr.cues[tr.cues.length - 1]?.end ?? 0)}</td>
                      <td>
                        {isRef
                          ? <Chip tone="accent" icon="star">{t('files.role.reference')}</Chip>
                          : <Button size="sm" variant="ghost" onClick={() => setReference(tr.id)}>{t('files.makeReference')}</Button>}
                      </td>
                      <td><Button size="sm" variant="ghost" iconOnly icon="trash" title={t('files.removeTrack')} aria-label={t('files.removeTrack')} onClick={() => removeTrack(tr.id)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="grow" />
        <div className={s.actions}>
          {tracks.length < 2 && tracks.length > 0 && <span className="muted">{t('files.needTwo')}</span>}
          <Button variant="primary" size="lg" icon="wand" disabled={tracks.length < 2 || running} onClick={() => void alignAll()}>
            {running ? t('align.running') : t('files.next')}
          </Button>
        </div>
      </section>
    </div>
  );
}
