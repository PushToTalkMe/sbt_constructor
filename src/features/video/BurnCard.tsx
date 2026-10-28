import { useEffect, useState } from 'react';
import { languageName } from '@core/encoding';
import { isWebAudio, type FilmAudio } from '@core/video/probe';
import {
  AUDIO_RATES, bitsPerPixel, canHalveRate, estimateSize, MIN_BPP, outputFps, pictureRateFor, progressOf, QUALITY_LEVELS,
  reencodesSound, RF_MAX, RF_MIN, samplePlan, type BurnPlan, type EncodeSpeed, type VideoCodec, type VideoEncoder,
} from '@core/video/burn';
import { useProject } from '@features/project/store';
import { useWatch } from '@features/watch/store';
import { revealFile, videoToolsAvailable } from '@platform/videoTools';
import { useI18n, useT, type MessageKey } from '@shared/i18n';
import { Button, Icon, Segmented, uiClass } from '@shared/ui';
import { ask } from '@shared/ui/Confirm';
import {
  burnCopiesPicture, cancelBurn, chooseFilm, currentPlan, defaultSubs, encodersFor, makeMainAudio, measuredRate, measureKey,
  measureSize, openFilm, setCodec, setCompression, setEncoder, startBurn, toggleAudio, useBurn,
} from './burn';
import { filmPathFor } from './filmPath';
import { formatBytes, formatDuration, formatRate } from './format';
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
  const plan = currentPlan(b);
  const key = measureKey(plan);
  // The expected size is measured shortly after the settings stop changing.
  useEffect(() => {
    if (!key || b.phase === 'running' || b.phase === 'probing') return;
    const timer = setTimeout(() => void measureSize(), 700);
    return () => clearTimeout(timer);
  }, [key, b.phase]);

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
            {plan && reencodesSound(plan) && (
              <label className={s.inline}>
                <span>{t('burn.audioRate')}</span>
                <select className={uiClass.select} value={b.compression.audioRate} disabled={busy} onChange={(e) => setCompression({ audioRate: Number(e.target.value) })}>
                  {AUDIO_RATES.map((r) => <option key={r} value={r}>{t(r === 160_000 ? 'burn.audioRate.handbrake' : 'burn.audioRate.option', { n: r / 1000 })}</option>)}
                </select>
              </label>
            )}
          </div>

          {copy ? (
            <p className={s.note}><Icon name="checkCircle" size={14} />{t('burn.copyNote')}</p>
          ) : plan && <CompressionControls plan={plan} busy={busy} />}

          {plan && b.phase !== 'running' && <ExpectedSize plan={plan} />}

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

const GIB = 1024 ** 3;
const SPEEDS: EncodeSpeed[] = ['fast', 'medium', 'slow'];

/** What the RF number means for the eye. */
const rfNote = (rf: number): MessageKey =>
  rf <= 19 ? 'burn.rf.best' : rf <= 23 ? 'burn.rf.good' : rf <= 26 ? 'burn.rf.compact' : rf <= 29 ? 'burn.rf.small' : 'burn.rf.tiny';

/** How hard the picture is compressed, as in HandBrake: a quality or a file size; format, encoder speed, frame rate. */
function CompressionControls({ plan, busy }: { plan: BurnPlan; busy: boolean }) {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const tools = useVideoTools((x) => x.status);
  const c = plan.compression;
  const film = plan.film;
  const sized = c.targetSize !== undefined;
  const encoders = ENCODER_ORDER.filter((e) => encodersFor(c.codec).includes(e));
  const fps = (n: number) => n.toLocaleString(lang, { maximumFractionDigits: 2 });

  const toSize = () => {
    // Start from what the chosen quality gives when that is smaller than the source, else from half the source;
    // rounded to 0.05 GB (0.1 GB from 2 GB up).
    const measured = measuredRate(plan);
    const expected = measured !== undefined ? estimateSize(plan, measured).bytes : undefined;
    const gb = (expected !== undefined && expected < film.size * 0.95 ? expected : film.size / 2) / GIB;
    const step = gb < 2 ? 0.05 : 0.1;
    setCompression({ targetSize: Math.max(step, Math.round(gb / step) * step) * GIB });
  };

  return (
    <fieldset className={s.fieldset} disabled={busy}>
      <div className={s.row}>
        <span className={uiClass.label}>{t('burn.compress')}</span>
        <Segmented<'quality' | 'size'> value={sized ? 'size' : 'quality'} label={t('burn.compress')}
          onChange={(m) => (m === 'size' ? toSize() : setCompression({ targetSize: undefined }))}
          options={[{ value: 'quality', label: t('burn.mode.quality') }, { value: 'size', label: t('burn.mode.size') }]} />
      </div>

      {sized ? <TargetSize plan={plan} /> : (
        <div className={s.row}>
          <Segmented<string> value={String(c.rf)} label={t('burn.quality')} onChange={(v) => setCompression({ rf: Number(v) })}
            options={QUALITY_LEVELS.map((l) => ({ value: String(l.rf), label: t(`burn.level.${l.id}` as MessageKey) }))} />
          <div className={s.rf}>
            <small className="muted">{t('burn.rf.better')}</small>
            <input type="range" min={RF_MIN} max={RF_MAX} step={1} value={c.rf} aria-label={t('burn.rf', { n: c.rf })}
              onChange={(e) => setCompression({ rf: Number(e.target.value) })} />
            <small className="muted">{t('burn.rf.smaller')}</small>
            <b>{t('burn.rf', { n: c.rf })}</b>
          </div>
          <small className="muted">{t(rfNote(c.rf))}</small>
        </div>
      )}

      {!!tools?.hevc.length && (
        <div className={s.row}>
          <span className={uiClass.label}>{t('burn.codec')}</span>
          <Segmented<VideoCodec> value={c.codec} label={t('burn.codec')} onChange={setCodec}
            options={[{ value: 'h264', label: t('burn.codec.h264') }, { value: 'h265', label: t('burn.codec.h265') }]} />
          <small className="muted">{t(c.codec === 'h264' ? 'burn.codec.h264Note' : plan.encoder === 'x264' ? 'burn.codec.h265CpuNote' : 'burn.codec.h265Note')}</small>
        </div>
      )}

      <div className={s.row}>
        <span className={uiClass.label}>{t('burn.preset')}</span>
        <Segmented<EncodeSpeed> value={c.speed} label={t('burn.preset')} onChange={(speed) => setCompression({ speed })}
          options={SPEEDS.map((x) => ({ value: x, label: t(`burn.preset.${x}` as MessageKey) }))} />
        <small className="muted">{t(`burn.preset.${c.speed}Note` as MessageKey)}</small>
      </div>

      {encoders.length > 1 && (
        <div className={s.row}>
          <span className={uiClass.label}>{t('burn.encoder')}</span>
          <Segmented<VideoEncoder> value={plan.encoder} label={t('burn.encoder')} onChange={setEncoder}
            options={encoders.map((e) => ({ value: e, label: t(`burn.encoder.${e}` as MessageKey) }))} />
          <small className="muted">{t(plan.encoder === 'x264' ? 'burn.encoder.cpuNote' : 'burn.encoder.gpuNote')}</small>
        </div>
      )}

      {canHalveRate(film) && (
        <div className={s.row}>
          <label className={s.inline}>
            <input type="checkbox" checked={c.halfRate} onChange={(e) => setCompression({ halfRate: e.target.checked })} />
            <span>{t('burn.halfRate', { from: fps(film.video!.fps), to: fps(film.video!.fps / 2) })}</span>
          </label>
          <small className="muted">{t('burn.halfRateNote')}</small>
        </div>
      )}
    </fieldset>
  );
}

/** "Размер файла": the size to hit, with what it means for the picture. */
function TargetSize({ plan }: { plan: BurnPlan }) {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const target = plan.compression.targetSize ?? 0;
  const shown = (n: number) => (n / GIB).toLocaleString(lang, { maximumFractionDigits: 2 });
  const [text, setText] = useState(() => shown(target));
  // Changed from outside (another film): the field follows.
  useEffect(() => { setText((cur) => (Math.abs(parse(cur) * GIB - target) > 1e6 ? shown(target) : cur)); }, [target]);
  const rate = pictureRateFor(plan, target);
  const bpp = bitsPerPixel(plan, rate);
  const film = plan.film;
  return (
    <div className={s.row}>
      <div className={s.inline}>
        <input className={`${uiClass.input} ${s.sizeField}`} inputMode="decimal" value={text} aria-label={t('burn.mode.size')}
          onChange={(e) => {
            setText(e.target.value);
            const n = parse(e.target.value);
            if (n > 0) setCompression({ targetSize: n * GIB });
          }} />
        <span>{t('burn.target.unit')}</span>
        <small className="muted">{t('burn.target.source', { size: formatBytes(film.size, lang, t) })}</small>
      </div>
      {rate <= 0 ? <p className={s.warn}><Icon name="alert" size={14} />{t('burn.target.tooSmall')}</p>
        : bpp < MIN_BPP[plan.compression.codec] ? <p className={s.warn}><Icon name="alert" size={14} />{t('burn.target.low')}</p>
        : target > film.size ? <p className={s.note}><Icon name="alertCircle" size={14} />{t('burn.target.bigger')}</p>
        : null}
      <small className="muted">{t(plan.encoder === 'x264' ? 'burn.target.twoPass' : 'burn.target.gpu')}</small>
    </div>
  );
}

/** "1,5" or "1.5" → 1.5; nonsense → 0. */
function parse(text: string): number {
  const n = Number(text.replace(',', '.').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/** The new file's expected size: measured on pieces of the film, the size asked for, or the copied picture. */
function ExpectedSize({ plan }: { plan: BurnPlan }) {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const measure = useBurn((x) => x.measure);
  const key = measureKey(plan);
  const m = key && measure?.key === key ? measure : null;
  const known = m?.phase === 'done' ? m.rate : measuredRate(plan);
  const est = estimateSize(plan, known);
  const bytes = (n: number) => formatBytes(n, lang, t);
  const rate = (n: number) => formatRate(n, lang, t);
  const busy = !!key && known === undefined && m?.phase !== 'failed';
  const change = plan.film.size > 0 ? est.bytes / plan.film.size - 1 : 0;
  const detail = est.how === 'measured' ? t('burn.est.measured', { n: samplePlan(plan).starts.length })
    : est.how === 'target' ? t('burn.est.target')
    : est.how === 'copy' ? t('burn.est.copy')
    : t('burn.est.guess');
  return (
    <div className={s.size} aria-live="polite">
      <span className={s.sizeLabel}>{t('burn.est.title')}</span>
      {busy ? (
        <div className={s.sizeMain}>
          <b>{t('burn.est.measuring')}</b>
          <span className="muted">{m ? t('burn.est.pieces', { done: m.done, total: m.total }) : ''}</span>
          <div className={s.bar}><span style={{ width: `${m ? Math.round((m.done / m.total) * 100) : 0}%` }} /></div>
        </div>
      ) : (
        <>
          <div className={s.sizeMain}>
            <b className={s.sizeValue}>≈ {bytes(est.bytes)}</b>
            {Math.abs(change) >= 0.01 && (
              <span className={change < 0 ? s.smaller : s.bigger}>
                {t(change < 0 ? 'burn.est.smaller' : 'burn.est.bigger', { n: Math.round(Math.abs(change) * 100), size: bytes(plan.film.size) })}
              </span>
            )}
          </div>
          <small className="muted">
            {t('burn.est.rates', { picture: rate(est.picture), sound: est.sound ? rate(est.sound) : t('burn.est.noSound') })}
            {plan.compression.halfRate && est.how !== 'copy' && outputFps(plan) !== plan.film.video?.fps ? ` · ${t('burn.fps', { n: outputFps(plan).toLocaleString(lang, { maximumFractionDigits: 2 }) })}` : ''}
            {' · '}{detail}
          </small>
        </>
      )}
    </div>
  );
}

/** Progress of the running job: share, time left, speed, expected size. */
function Running() {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const b = useBurn();
  const p = b.progress;
  const elapsed = (Date.now() - b.startedAt) / 1000;
  const { share, left, finalSize } = p && b.film ? progressOf(p, b.film.duration, elapsed) : { share: 0, left: undefined, finalSize: undefined };
  const finishing = share >= 0.999;
  const passes = p?.passes ?? 1;
  return (
    <div className={s.progress} role="status">
      <span className="grow">
        {!p ? t('burn.starting')
          : finishing ? t('burn.finishing')
          : [
            passes > 1 ? t('burn.pass', { n: (p.pass ?? 0) + 1, of: passes }) : '',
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
