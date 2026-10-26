import { languageName } from '@core/encoding';
import { formatShortTime } from '@core/formats';
import { useProject } from '@features/project/store';
import { useI18n, useT, type MessageKey } from '@shared/i18n';
import { Button, Chip, Icon, uiClass } from '@shared/ui';
import { VideoToolsOffer } from '@features/video/VideoToolsCard';
import { applyAudioSync, cancelAudioSync, canReadTrack, frameRates, probeAudio, runAudioSync, spokenLines, useAudioSync } from './audioSync';
import { useWatch } from './store';
import s from './WatchScreen.module.css';

const QUALITY_TONE = { good: 'ok', fair: 'warn', poor: 'bad' } as const;

/**
 * "Time by the sound": the subtitles move (and speed up or slow down) to sit on this video's speech —
 * no neural network, nothing leaves the device.
 */
export function AudioSyncCard() {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const file = useWatch((w) => w.file);
  const st = useAudioSync();
  const aligning = useProject((p) => p.running);
  if (!file) return null;
  const forThis = st.file === file;
  const phase = forThis ? st.phase : 'idle';
  /** "2,12 с", "45,3 с", "4 мин 29 с". */
  const amount = (n: number) => {
    const a = Math.abs(n);
    if (a < 90) return t('audioSync.sec', { n: a.toLocaleString(lang, { maximumFractionDigits: a < 10 ? 2 : 1 }) });
    return t('audioSync.minSec', { m: Math.floor(a / 60), s: Math.round(a % 60) });
  };

  const run = () => runAudioSync(t('burn.locate', { name: file.name }));
  const findCuts = () => runAudioSync(t('burn.locate', { name: file.name }), true);
  const start = async () => {
    if (!forThis || phase === 'idle' || phase === 'error') await probeAudio(file);
    const cur = useAudioSync.getState();
    // One sound track to read: start at once; several: the user picks.
    if (cur.phase === 'ready' && cur.tracks.filter((x) => canReadTrack(x, cur.ffmpeg)).length === 1) void run();
  };

  const trackLabel = (x: (typeof st.tracks)[number]) => {
    const name = x.lang ? languageName(x.lang, lang) : t('audioSync.noLang');
    const how = x.readable ? '' : ` (${t(st.ffmpeg === 'ready' ? 'audioSync.viaFfmpeg' : 'audioSync.unreadable')})`;
    return `${name.charAt(0).toLocaleUpperCase(lang)}${name.slice(1)}${x.name ? ` · ${x.name}` : ''} — ${x.kind.toUpperCase()} ${x.channels > 2 ? `${x.channels === 6 ? '5.1' : `${x.channels} ch`}` : x.channels === 1 ? 'mono' : 'stereo'}${how}`;
  };

  const summary = () => {
    const r = st.result!;
    const lines = spokenLines();
    const first = lines[0]?.start ?? 0;
    // The end of the film: the last line, or where the video ends if it is shorter.
    const last = Math.min(lines[lines.length - 1]?.end ?? first, st.duration ? (st.duration - r.offset) / r.scale : Infinity);
    // How far each moment has to move: positive — the line comes before its speech.
    const atStart = (r.scale - 1) * first + r.offset, atEnd = (r.scale - 1) * last + r.offset;
    const by = (d: number) => t(d >= 0 ? 'audioSync.earlyBy' : 'audioSync.lateBy', { n: amount(d) });
    const fps = frameRates(r.scale);
    const used = r.points.filter((p) => p.used).length;
    return (
      <div className={s.syncResult}>
        <div className={s.syncHead}>
          <Icon name="wave" />
          <b className="grow">{Math.abs(r.scale - 1) < 0.0002 ? t('audioSync.constant', { by: by(r.offset) }) : t('audioSync.drift', { start: by(atStart), end: by(atEnd) })}</b>
          <Chip tone={QUALITY_TONE[r.quality]}>{t(`audioSync.quality.${r.quality}` as MessageKey)}</Chip>
        </div>
        {fps && <p>{t('audioSync.fps', fps)}</p>}
        {!fps && Math.abs(r.scale - 1) >= 0.0002 && <p>{t('audioSync.speed', { k: r.scale.toLocaleString(lang, { maximumFractionDigits: 5 }) })}</p>}
        <p className="muted">{t('audioSync.details', { used, total: r.points.length, spread: amount(r.spread) })}</p>
        {r.quality === 'poor' && <p className={s.syncWarn}><Icon name="alert" size={13} />{t('audioSync.poorNote')}</p>}
        {!st.cutting && (
          <button type="button" className={s.syncLink} disabled={aligning} onClick={() => void findCuts()}>
            <Icon name="scissors" size={13} />{t(r.quality === 'good' ? 'audioSync.cutsAsk' : 'audioSync.cutsAskPoor')}
          </button>
        )}
        {st.cutting && <p className="muted">{t('audioSync.cutsNone')}</p>}
        <div className={s.syncActions}>
          <Button size="sm" variant="ghost" onClick={() => useAudioSync.getState().close()}>{t('action.close')}</Button>
          <Button size="sm" variant="primary" icon="check" disabled={aligning} onClick={() => void applyAudioSync().then(() => useProject.getState().showToast(t('audioSync.applied')))}>
            {t('audioSync.apply')}
          </Button>
        </div>
      </div>
    );
  };

  /** Another cut of the film: where the shift changes, what was cut out or added, how many lines go. */
  const cutsSummary = () => {
    const { result: c, lines } = st.cuts!;
    const at = (i: number, offset: number) => c.scale * lines[i].start + offset;
    const places = c.pieces.slice(1).map((p, k) => {
      const prev = c.pieces[k];
      const gap = c.absent.find((a) => a.first > prev.last && a.last < p.first);
      const change = p.offset - prev.offset;
      return { video: at(p.first, p.offset), change, lines: gap ? gap.last - gap.first + 1 : 0 };
    });
    const gone = places.reduce((sum, x) => sum + x.lines, 0);
    const fps = frameRates(c.scale);
    return (
      <div className={s.syncResult}>
        <div className={s.syncHead}>
          <Icon name="scissors" />
          <b className="grow">{t('audioSync.cutsFound', { n: places.length })}</b>
          <Chip tone={QUALITY_TONE[c.quality]}>{t(`audioSync.quality.${c.quality}` as MessageKey)}</Chip>
        </div>
        <ul className={s.cutList}>
          {places.map((x, i) => (
            <li key={i}>
              <span className="mono">{formatShortTime(Math.max(0, x.video))}</span>
              <span className="grow">
                {x.change < 0
                  ? (x.lines ? t('audioSync.cutRemovedLines', { by: amount(x.change), n: x.lines }) : t('audioSync.cutRemoved', { by: amount(x.change) }))
                  : t('audioSync.cutAdded', { by: amount(x.change) })}
              </span>
            </li>
          ))}
        </ul>
        {fps && <p>{t('audioSync.fps', fps)}</p>}
        <p className="muted">{gone ? t('audioSync.cutsNote', { n: gone }) : t('audioSync.cutsNoteKeep')}</p>
        {c.quality === 'poor' && <p className={s.syncWarn}><Icon name="alert" size={13} />{t('audioSync.poorNote')}</p>}
        <div className={s.syncActions}>
          <Button size="sm" variant="ghost" onClick={() => useAudioSync.getState().close()}>{t('action.close')}</Button>
          <Button size="sm" variant="primary" icon="check" disabled={aligning} onClick={() => void applyAudioSync().then(() => useProject.getState().showToast(t('audioSync.cutsApplied')))}>
            {t('audioSync.apply')}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className={s.field}>
      <span className={uiClass.label}>{t('audioSync.title')}</span>
      <small className="muted">{t('audioSync.hint')}</small>
      {(phase === 'idle' || phase === 'probing') && (
        <Button variant="soft" icon="wave" disabled={phase === 'probing' || aligning} onClick={() => void start()}>{t('audioSync.start')}</Button>
      )}
      {phase === 'ready' && (
        <>
          {st.tracks.length > 1 && (
            <select className={uiClass.select} value={st.track ?? ''} onChange={(e) => st.choose(Number(e.target.value))} aria-label={t('audioSync.track')}>
              {st.tracks.map((x) => <option key={x.number} value={x.number} disabled={!canReadTrack(x, st.ffmpeg)}>{trackLabel(x)}</option>)}
            </select>
          )}
          <Button variant="soft" icon="wave" disabled={st.track === null || aligning} onClick={() => void run()}>{t('audioSync.run')}</Button>
          {st.ffmpeg === 'installable' && st.tracks.some((x) => !x.readable) && <VideoToolsOffer need="audio" onReady={() => void start()} />}
        </>
      )}
      {phase === 'working' && (
        <div className={s.syncProgress}>
          <span className="grow">
            {st.stage === 'match' ? t(st.cutting ? 'audioSync.cutsMatching' : 'audioSync.matching')
              : t(st.cutting ? 'audioSync.cutsReading' : 'audioSync.reading', { n: Math.round(st.share * 100) })}
          </span>
          <Button size="sm" variant="ghost" onClick={cancelAudioSync}>{t('embedded.stop')}</Button>
          <div className={s.syncBar}><span style={{ width: `${Math.round((st.stage === 'match' ? 1 : st.share) * 100)}%` }} /></div>
        </div>
      )}
      {phase === 'done' && (st.cuts && st.cuts.result.pieces.length > 1 ? cutsSummary() : st.result && summary())}
      {phase === 'error' && (
        <div className={s.syncError}>
          <Icon name="alertCircle" size={14} />
          <span className="grow">{t(`audioSync.error.${['noAudio', 'codec', 'noLines', 'noMatch', 'unknownContainer', 'damaged', 'otherFile'].includes(st.error ?? '') ? st.error : 'failed'}` as MessageKey)}</span>
          <Button size="sm" variant="ghost" onClick={() => void start()}>{t('spell.retry')}</Button>
        </div>
      )}
      {phase === 'error' && st.error === 'noMatch' && !st.cutting && (
        <button type="button" className={s.syncLink} disabled={aligning} onClick={() => void findCuts()}>
          <Icon name="scissors" size={13} />{t('audioSync.cutsAskPoor')}
        </button>
      )}
      {phase === 'error' && st.error === 'codec' && st.ffmpeg === 'installable' && <VideoToolsOffer need="audio" onReady={() => void start()} />}
    </div>
  );
}
