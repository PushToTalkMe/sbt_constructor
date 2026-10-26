import { useEffect } from 'react';
import { languageName } from '@core/encoding';
import { isWebAudio, type FilmAudio } from '@core/video/probe';
import { progressOf, type BurnQuality, type VideoEncoder } from '@core/video/burn';
import { useProject } from '@features/project/store';
import { useWatch } from '@features/watch/store';
import { revealFile, videoToolsAvailable } from '@platform/videoTools';
import { useI18n, useT, type MessageKey } from '@shared/i18n';
import { Button, Icon, Segmented, uiClass } from '@shared/ui';
import { ask } from '@shared/ui/Confirm';
import { burnCopiesPicture, cancelBurn, chooseFilm, defaultSubs, makeMainAudio, openFilm, startBurn, toggleAudio, useBurn } from './burn';
import { filmPathFor } from './filmPath';
import { formatBytes, formatDuration } from './format';
import { checkVideoTools, toolsReady, useVideoTools } from './tools';
import { VideoToolsLine, VideoToolsOffer } from './VideoToolsCard';
import s from './video.module.css';

const ENCODER_ORDER: VideoEncoder[] = ['nvenc', 'qsv', 'amf', 'x264'];

/**
 * "Video with burned-in subtitles": the film from the disk → an MP4 for Google Drive and any browser, the picture's
 * size and frame rate kept, the subtitles drawn into the picture. Runs FFmpeg in the Windows app.
 */
export function BurnCard() {
  const t = useT();
  const tools = useVideoTools((x) => x.status);
  useEffect(() => { void checkVideoTools(); }, []);
  const ready = videoToolsAvailable && toolsReady(tools, 'burn');
  return (
    <section className={s.card}>
      <div className={s.cardHead}>
        <span className={s.offerIcon}><Icon name="film" size={18} /></span>
        <div className="grow">
          <h3 className={s.h}>{t('burn.title')}</h3>
          <p className="muted">{t('burn.hint')}</p>
        </div>
      </div>
      {ready ? <BurnBody /> : <VideoToolsOffer need="burn" />}
    </section>
  );
}

function BurnBody() {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const b = useBurn();
  const tools = useVideoTools((x) => x.status);
  const tracks = useProject((p) => p.tracks);
  const order = useProject((p) => p.order);
  const look = useProject((p) => p.look);
  const aligning = useProject((p) => p.running);
  const watchFile = useWatch((w) => w.file);
  const film = b.film;
  const busy = b.phase === 'running' || b.phase === 'probing';
  const copy = burnCopiesPicture(b);
  // The chosen track was removed from the project: another one is chosen instead of a blank choice.
  const subsValid = b.subs === 'none' || (b.subs === 'all' && tracks.length > 1) || tracks.some((x) => x.id === b.subs);
  useEffect(() => { if (film && !subsValid && b.phase !== 'running') b.set({ subs: defaultSubs() }); }, [film, subsValid, b]);
  const cap = (x: string) => x.charAt(0).toLocaleUpperCase(lang) + x.slice(1);
  const bytes = (n: number) => formatBytes(n, lang, t);

  const takeWatched = async () => {
    if (!watchFile) return;
    const path = await filmPathFor(watchFile, t('burn.locate', { name: watchFile.name }));
    if (path === 'other') useProject.getState().notify(t('burn.otherFile', { name: watchFile.name }));
    else if (path) await openFilm(path);
  };

  const start = async () => {
    const outcome = await startBurn({ saveTitle: t('burn.saveTitle') }, async (free, need) => (await ask({
      title: t('burn.space.title'),
      text: t('burn.space.text', { free: bytes(free), need: bytes(need) }),
      ok: t('burn.space.go'),
      cancel: t('action.cancel'),
    })) === 'ok');
    if (outcome === 'started' && useBurn.getState().phase === 'done') useProject.getState().showToast(t('burn.doneToast'));
  };

  const audioLabel = (a: FilmAudio) => {
    const name = a.language ? cap(languageName(a.language, lang)) : t('audioSync.noLang');
    const ch = a.channels > 2 ? (a.channels === 6 ? '5.1' : a.channels === 8 ? '7.1' : `${a.channels} ch`) : a.channels === 1 ? 'mono' : 'stereo';
    const to = isWebAudio(a) ? t('burn.audioKeep') : t('burn.audioAac');
    return `${name}${a.title ? ` · ${a.title}` : ''} — ${a.codec.toUpperCase()} ${ch} → ${to}`;
  };

  const v = film?.video;
  const encoders = ENCODER_ORDER.filter((e) => tools?.encoders.includes(e));

  return (
    <div className={s.body}>
      <VideoToolsLine />

      <div className={s.row}>
        <span className={uiClass.label}>{t('burn.film')}</span>
        {film && b.path ? (
          <div className={s.film}>
            <Icon name="film" size={16} />
            <div className="grow">
              <b className="ell" title={b.path}>{b.path.split(/[\\/]/).pop()}</b>
              {v && (
                <small className="muted">
                  {[`${v.width}×${v.height}`, t('burn.fps', { n: v.fps.toLocaleString(lang, { maximumFractionDigits: 3 }) }), v.codec.toUpperCase(),
                    formatDuration(film.duration, t), bytes(film.size)].join(' · ')}
                </small>
              )}
            </div>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void chooseFilm(t('burn.pickTitle'))}>{t('burn.otherFilm')}</Button>
          </div>
        ) : (
          <div className={s.actions}>
            <Button variant="soft" icon="folderOpen" disabled={busy} onClick={() => void chooseFilm(t('burn.pickTitle'))}>{b.phase === 'probing' ? t('burn.reading') : t('burn.pick')}</Button>
            {watchFile && <Button variant="ghost" icon="film" disabled={busy} onClick={() => void takeWatched()}>{t('burn.fromWatch', { name: watchFile.name })}</Button>}
          </div>
        )}
      </div>

      {v && (
        <>
          {v.hdr && <p className={s.note}><Icon name="alert" size={14} />{t(tools?.tonemap ? 'burn.hdr' : 'burn.hdrNoTonemap')}</p>}
          {v.dolbyVision === 5 && <p className={s.warn}><Icon name="alert" size={14} />{t('burn.dv5')}</p>}
          {v.interlaced && <p className={s.note}><Icon name="alertCircle" size={14} />{t('burn.interlaced')}</p>}

          <label className={s.row}>
            <span className={uiClass.label}>{t('burn.subs')}</span>
            <select className={uiClass.select} value={b.subs} disabled={busy} onChange={(e) => b.set({ subs: e.target.value })}>
              {order.map((id) => tracks.find((x) => x.id === id)).filter((x) => !!x).map((x) => (
                <option key={x.id} value={x.id}>{cap(languageName(x.lang, lang))} — {x.fileName}</option>
              ))}
              {tracks.length > 1 && <option value="all">{t('burn.subsAll', { look: t(`export.look.${look}` as MessageKey) })}</option>}
              <option value="none">{t('burn.subsNone')}</option>
            </select>
          </label>

          {b.subs !== 'none' && (
            <label className={s.row}>
              <span className={uiClass.label}>{t('burn.size', { n: Math.round(b.size * 100) })}</span>
              <input type="range" min={0.6} max={1.8} step={0.05} value={b.size} disabled={busy} onChange={(e) => b.set({ size: Number(e.target.value) })} />
            </label>
          )}

          <div className={s.row}>
            <span className={uiClass.label}>{t('burn.audio')}</span>
            {film.audio.length ? (
              <div className={s.tracks}>
                {film.audio.map((a) => {
                  const kept = b.audio.includes(a.index), main = b.audio[0] === a.index;
                  return (
                    <div key={a.index} className={s.track} data-kept={kept || undefined}>
                      <label className="grow">
                        <input type="checkbox" checked={kept} disabled={busy} onChange={(e) => toggleAudio(a.index, e.target.checked)} />
                        <span>{audioLabel(a)}</span>
                      </label>
                      {main ? <span className={s.main}>{t('burn.audioMain')}</span>
                        : kept && <Button size="sm" variant="ghost" disabled={busy} onClick={() => makeMainAudio(a.index)}>{t('burn.audioMakeMain')}</Button>}
                    </div>
                  );
                })}
              </div>
            ) : <small className="muted">{t('burn.noAudioInFilm')}</small>}
            {b.audio.length > 1 && <small className="muted">{t('burn.audioSeveral')}</small>}
            {film.audio.length > 0 && !b.audio.length && <small className="muted">{t('burn.noAudio')}</small>}
          </div>

          {copy ? (
            <p className={s.note}><Icon name="checkCircle" size={14} />{t('burn.copyNote')}</p>
          ) : (
            <>
              <div className={s.row}>
                <span className={uiClass.label}>{t('burn.quality')}</span>
                <Segmented<BurnQuality> value={b.quality} label={t('burn.quality')} onChange={(quality) => b.set({ quality })}
                  options={[{ value: 'original', label: t('burn.quality.original') }, { value: 'compact', label: t('burn.quality.compact') }]} />
                <small className="muted">{t(`burn.quality.${b.quality}Note` as MessageKey)}</small>
              </div>
              {encoders.length > 1 && (
                <div className={s.row}>
                  <span className={uiClass.label}>{t('burn.encoder')}</span>
                  <Segmented<VideoEncoder> value={b.encoder ?? encoders[0]} label={t('burn.encoder')} onChange={(encoder) => b.set({ encoder })}
                    options={encoders.map((e) => ({ value: e, label: t(`burn.encoder.${e}` as MessageKey) }))} />
                  <small className="muted">{t(b.encoder === 'x264' ? 'burn.encoder.cpuNote' : 'burn.encoder.gpuNote')}</small>
                </div>
              )}
            </>
          )}

          {b.phase === 'running' ? <Running /> : (
            <div className={s.actions}>
              <Button variant="primary" size="lg" icon="download" disabled={busy || aligning || !b.encoder} onClick={() => void start()}>
                {b.subs === 'none' ? t('burn.startRemux') : t('burn.start')}
              </Button>
            </div>
          )}
        </>
      )}

      {b.phase === 'done' && b.result && (
        <div className={s.done}>
          <Icon name="checkCircle" size={16} />
          <span className="grow">{t('burn.done', { name: b.result.output.split(/[\\/]/).pop() ?? '', size: bytes(b.result.size), time: formatDuration(b.result.seconds, t) })}</span>
          <Button size="sm" variant="soft" icon="folderOpen" onClick={() => void revealFile(b.result!.output)}>{t('burn.reveal')}</Button>
        </div>
      )}
      {b.phase === 'error' && b.error && (
        <div className={s.error}>
          <Icon name="alertCircle" size={14} />
          <span className="grow">{burnError(b.error, t)}</span>
        </div>
      )}
    </div>
  );
}

function burnError(code: string, t: ReturnType<typeof useT>): string {
  if (code === 'noVideo') return t('burn.err.noVideo');
  if (code === 'same') return t('burn.err.same');
  if (code === 'noSubs') return t('burn.err.noSubs');
  if (code === 'ffmpeg-missing') return t('burn.err.missing');
  if (/No space left|There is not enough space/i.test(code)) return t('burn.err.space');
  return t('burn.err.failed', { error: code.split('\n').slice(-3).join(' ') });
}

/** Progress of the running job: share, time left, speed, expected size. */
function Running() {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const b = useBurn();
  const p = b.progress;
  const { share, left, finalSize } = p && b.film ? progressOf(p, b.film.duration) : { share: 0, left: undefined, finalSize: undefined };
  const finishing = share >= 0.999;
  return (
    <div className={s.progress} role="status">
      <span className="grow">
        {!p ? t('burn.starting')
          : finishing ? t('burn.finishing')
          : [
            `${Math.floor(share * 100)} %`,
            left !== undefined ? t('burn.left', { time: formatDuration(left, t) }) : '',
            p.fps ? t('burn.speed', { fps: Math.round(p.fps), x: p.speed.toLocaleString(lang, { maximumFractionDigits: 1 }) }) : '',
            finalSize ? t('burn.expected', { size: formatBytes(finalSize, lang, t) }) : '',
          ].filter(Boolean).join(' · ')}
      </span>
      <Button size="sm" variant="ghost" onClick={cancelBurn}>{t('burn.stop')}</Button>
      <div className={s.bar}><span style={{ width: `${Math.round(share * 100)}%` }} /></div>
    </div>
  );
}

/** The running job in the header, on every screen. */
export function BurnIndicator() {
  const t = useT();
  const phase = useBurn((x) => x.phase);
  const p = useBurn((x) => x.progress);
  const duration = useBurn((x) => x.film?.duration ?? 0);
  if (phase !== 'running') return null;
  const share = p ? progressOf(p, duration).share : 0;
  return (
    <button type="button" className={s.indicator} title={t('burn.title')} onClick={() => useProject.getState().setTab('export')}>
      <span className={s.spin}><Icon name="film" size={14} /></span>
      <span>{t('burn.indicator', { n: Math.floor(share * 100) })}</span>
      <span className={s.miniBar}><span style={{ width: `${Math.round(share * 100)}%` }} /></span>
    </button>
  );
}
