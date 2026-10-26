import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type DragEvent, type Ref } from 'react';
import { stripTags } from '@core/formats/tags';
import type { MergedLook } from '@core/merge/export';
import type { GridRow } from '@core/merge/grid';
import { useEmbedded } from '@features/embedded/EmbeddedDialog';
import { AudioSyncCard } from './AudioSyncCard';
import { SubtitleLayer, type StageLine } from '@features/preview/Stage';
import { colorIndex, useRows, useTextOf } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { pickFiles } from '@platform/files';
import { enterFullscreen, exitFullscreen } from '@platform/fullscreen';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon, LangBadge, uiClass } from '@shared/ui';
import { isVideoFile, rowBefore, rowsAt, useWatch, VIDEO_ACCEPT } from './store';
import s from './WatchScreen.module.css';

const LOOKS: MergedLook[] = ['stack', 'split', 'accent'];

/** "1:02:03" / "2:03" for the player clock. */
function clock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes > 1024 ** 3 ? 0 : 1)} MB`;

/** "+1,5" / "−0,3" / "0,0" — an offset in seconds with its sign. */
const signed = (n: number, lang: string) =>
  `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 2 })}`;

/** Subtitles earlier (G) or later (H) by this much per key press. */
const OFFSET_STEP = 0.1;

/** Opens the first video among the files (picked or dropped). */
const openVideo = (files: readonly File[]) => {
  const file = files.find(isVideoFile) ?? files[0];
  if (file) useWatch.getState().open(file);
};

interface PlayerHandle {
  seek(time: number): void;
}

/**
 * Watching a video with the subtitles exactly as they will be exported (every edit, time change and cut row) —
 * a check of how they sit on this particular video. The video plays from the disk; nothing in the project changes.
 */
export function WatchScreen() {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const run = useProject((st) => st.run);
  const tracks = useProject((st) => st.tracks);
  const referenceId = useProject((st) => st.referenceId);
  const order = useProject((st) => st.order);
  const look = useProject((st) => st.look);
  const timeShift = useProject((st) => st.timeShift);
  const timeScale = useProject((st) => st.timeScale);
  const timeCuts = useProject((st) => st.timeCuts);
  const aligning = useProject((st) => st.running);
  const rows = useRows();
  const textOf = useTextOf();
  const url = useWatch((w) => w.url);
  const name = useWatch((w) => w.name);
  const size = useWatch((w) => w.size);
  const mode = useWatch((w) => w.mode);
  const hidden = useWatch((w) => w.hidden);
  const offset = useWatch((w) => w.offset);
  const scale = useWatch((w) => w.scale);
  const set = useWatch((w) => w.set);
  const player = useRef<PlayerHandle>(null);
  const [current, setCurrent] = useState(-1);

  const byId = useMemo(() => new Map(tracks.map((x) => [x.id, x])), [tracks]);
  const ordered = useMemo(() => order.filter((id) => byId.has(id)), [order, byId]);
  const single = mode !== 'all' && byId.has(mode) ? mode : null;
  const shownIds = useMemo(() => (single ? [single] : ordered.filter((id) => !hidden.includes(id))), [single, ordered, hidden]);
  const partsOf = useCallback(
    (row: GridRow): StageLine[] => shownIds.map((id) => ({ text: textOf(row, id), dir: byId.get(id)!.dir, lang: byId.get(id)!.lang })),
    [shownIds, textOf, byId],
  );
  // Only rows with something to show: one language alone skips the rows where it has no line.
  const shown = useMemo(() => rows.filter((r) => shownIds.some((id) => textOf(r, id).trim())), [rows, shownIds, textOf]);

  if (!run) return <div className={s.empty}>{t('watch.needRun')}</div>;

  const toggleHidden = (id: string) => set({ hidden: hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id] });
  const seconds = (n: number) => t('watch.seconds', { n: signed(n, lang) });
  const shift = (d: number) => set({ offset: Math.round((offset + d) * 10) / 10 });
  /**
   * Moves the subtitles themselves. The offset found by eye goes into them, so the picture stays the same
   * (the watching offset drops by as much); going back to the file times shows them where the files have them.
   */
  const apply = async (n: number, fromOffset: boolean) => {
    const project = useProject.getState();
    await project.shiftAll(n, () => {
      if (fromOffset) set({ offset: Math.round((useWatch.getState().offset - n) * 1000) / 1000 });
    });
    project.showToast(t('watch.shifted', { n: seconds(n) }));
  };
  /** Back to the times of the files: the shift, the speed change and the cuts are undone. */
  const restoreTimes = async () => {
    const project = useProject.getState();
    await project.restoreTimes();
    project.showToast(t('watch.restored'));
  };
  const nearby = current < 0 ? shown.slice(0, 8).map((row, k) => ({ row, i: k })) : shown.slice(Math.max(0, current - 3), current + 9).map((row, k) => ({ row, i: Math.max(0, current - 3) + k }));
  const currentRow = shown[current];

  return (
    <div className={s.screen}>
      <section className={s.main}>
        {url
          ? <Player key={url} handle={player} rows={shown} partsOf={partsOf} look={single ? 'stack' : look} onRow={setCurrent} />
          : <VideoDrop />}
      </section>

      <aside className={s.side}>
        <div>
          <h2 className={s.h}>{t('watch.title')}</h2>
          <p className="muted">{t('watch.hint')}</p>
        </div>
        {url && (
          <div className={s.file}>
            <Icon name="film" />
            <span className="ell grow" title={name}>{name}</span>
            <span className="faint">{megabytes(size)}</span>
            <Button size="sm" variant="ghost" iconOnly icon="subs" title={t('watch.embedded')} aria-label={t('watch.embedded')}
              onClick={() => { const f = useWatch.getState().file; if (f) useEmbedded.getState().show(f); }} />
            <Button size="sm" variant="ghost" iconOnly icon="upload" title={t('watch.other')} aria-label={t('watch.other')} onClick={() => void pickFiles(VIDEO_ACCEPT, false).then(openVideo)} />
            <Button size="sm" variant="ghost" iconOnly icon="x" title={t('watch.close')} aria-label={t('watch.close')} onClick={() => useWatch.getState().close()} />
          </div>
        )}

        <div className={uiClass.label}>{t('watch.subs')}</div>
        <div className={s.modes}>
          <label className={s.mode}>
            <input type="radio" name="watch-mode" checked={!single} onChange={() => set({ mode: 'all' })} />
            <span className="grow"><b>{t('watch.all')}</b><small>{t('watch.allNote')}</small></span>
          </label>
          {!single && (
            <div className={s.langs}>
              {ordered.map((id) => (
                <label key={id} className={s.lang} title={byId.get(id)!.fileName}>
                  <input type="checkbox" checked={!hidden.includes(id)} onChange={() => toggleHidden(id)} />
                  <LangBadge lang={byId.get(id)!.lang} color={colorIndex(tracks, referenceId, id)} />
                </label>
              ))}
            </div>
          )}
          {ordered.map((id) => (
            <label key={id} className={s.mode} title={`${byId.get(id)!.fileName} — ${t('watch.onlyNote')}`}>
              <input type="radio" name="watch-mode" checked={single === id} onChange={() => set({ mode: id })} />
              <LangBadge lang={byId.get(id)!.lang} color={colorIndex(tracks, referenceId, id)} />
              <span className="grow ell">{t('watch.only')}</span>
            </label>
          ))}
        </div>

        {!single && (
          <>
            <div className={uiClass.label}>{t('watch.look')}</div>
            <div className={s.segmented}>
              {LOOKS.map((l) => (
                <button key={l} type="button" aria-pressed={look === l} onClick={() => useProject.getState().setExport({ look: l })}>{t(`export.look.${l}`)}</button>
              ))}
            </div>
          </>
        )}

        <label className={s.field}>
          <span className={uiClass.label}>{t('watch.size')} · {Math.round(scale * 100)}%</span>
          <input type="range" min={0.6} max={1.8} step={0.05} value={scale} onChange={(e) => set({ scale: Number(e.target.value) })} />
        </label>

        <div className={s.field}>
          <span className={uiClass.label}>{t('watch.offset')}</span>
          <div className={s.offset}>
            <Button size="sm" variant="ghost" onClick={() => shift(-1)}>−1</Button>
            <Button size="sm" variant="ghost" onClick={() => shift(-0.1)}>−0,1</Button>
            <b className="mono">{seconds(offset)}</b>
            <Button size="sm" variant="ghost" onClick={() => shift(0.1)}>+0,1</Button>
            <Button size="sm" variant="ghost" onClick={() => shift(1)}>+1</Button>
            <Button size="sm" variant="ghost" iconOnly icon="undo" disabled={!offset} title={t('watch.reset')} aria-label={t('watch.reset')} onClick={() => set({ offset: 0 })} />
          </div>
          <small className="muted">{t('watch.offsetNote')}</small>
          <Button variant="primary" icon="clock" disabled={!offset || aligning} onClick={() => void apply(offset, true)}>
            {offset ? t('watch.apply', { n: seconds(offset) }) : t('watch.applyIdle')}
          </Button>
          <small className="muted">{t('watch.applyNote')}</small>
          {(timeShift !== 0 || timeScale !== 1 || timeCuts.length > 0) && (
            <div className={s.applied}>
              <Icon name="checkCircle" size={14} />
              <span className="grow">
                {timeScale !== 1
                  ? t('watch.appliedScale', { k: timeScale.toLocaleString(lang, { maximumFractionDigits: 5 }), n: seconds(timeShift) })
                  : t('watch.applied', { n: seconds(timeShift) })}
                {timeCuts.length > 0 && ` ${t('watch.appliedCuts', { n: timeCuts.length })}`}
              </span>
              <Button size="sm" variant="ghost" icon="undo" disabled={aligning} onClick={() => void restoreTimes()}>{t('watch.unshift')}</Button>
            </div>
          )}
        </div>

        <AudioSyncCard />

        {url && (
          <div className={s.field}>
            <span className={uiClass.label}>{t('watch.nearby')}</span>
            <div className={s.nearby}>
              {nearby.map(({ row, i }) => (
                <button key={row.key} type="button" className={s.cue} aria-current={i === current || undefined}
                  onClick={() => player.current?.seek(row.start + offset + 0.01)}>
                  <span className="mono faint">{clock(row.start + offset)}</span>
                  <span className={s.cueText}>
                    {partsOf(row).filter((p) => p.text.trim()).map((p, k) => <span key={k} dir="auto">{stripTags(p.text).replace(/\s*\n\s*/g, ' ')}</span>)}
                  </span>
                </button>
              ))}
            </div>
            {currentRow && (
              <Button size="sm" variant="soft" icon="arrowRight" onClick={() => { useProject.getState().select(currentRow.key); useProject.getState().setTab('align'); }}>
                {t('watch.showInTable')}
              </Button>
            )}
          </div>
        )}
        <p className={s.keys}>{t('watch.keys')}</p>
      </aside>
    </div>
  );
}

/** No video yet: a drop zone that also opens the file picker. */
function VideoDrop() {
  const t = useT();
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    openVideo(Array.from(e.dataTransfer.files));
  };
  return (
    <button type="button" className={s.drop} data-over={over || undefined}
      onClick={() => void pickFiles(VIDEO_ACCEPT, false).then(openVideo)}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
      <span className={s.dropIcon}><Icon name="film" size={28} /></span>
      <b>{t('watch.drop')}</b>
      <span className="muted">{t('watch.pick')}</span>
      <span className={s.formats}>{t('watch.formats')}</span>
      <span className={s.privacy}><Icon name="shield" size={14} />{t('watch.privacy')}</span>
    </button>
  );
}

type Problem = 'error' | 'noPicture' | 'noSound';

interface PlayerProps {
  handle: Ref<PlayerHandle>;
  /** Rows to show, sorted by start. */
  rows: GridRow[];
  partsOf: (row: GridRow) => StageLine[];
  look: MergedLook;
  /** The last row that started (for the list next to the player). */
  onRow: (index: number) => void;
}

/**
 * The video with our own subtitle layer on top of the picture (not on the black bars), sized from the picture height.
 * Which rows are on screen is checked every frame while playing, so a line appears and leaves on time.
 */
function Player({ handle, rows, partsOf, look, onRow }: PlayerProps) {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const url = useWatch((w) => w.url)!;
  const name = useWatch((w) => w.name);
  const offset = useWatch((w) => w.offset);
  const scale = useWatch((w) => w.scale);
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // Coming back to the screen: the video continues where it was.
  const resumeAt = useRef(useWatch.getState().time);
  const [now, setNow] = useState(resumeAt.current);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [active, setActive] = useState<number[]>([]);
  const [frame, setFrame] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [full, setFull] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  // A changed offset is shown over the picture for a moment (also in full screen, where the panel is hidden).
  const [hud, setHud] = useState(false);
  const shownOffset = useRef(offset);
  useEffect(() => {
    if (shownOffset.current === offset) return;
    shownOffset.current = offset;
    // Back to zero (reset, or the offset went into the subtitles) needs no notice over the picture.
    if (!offset) { setHud(false); return; }
    setHud(true);
    const timer = setTimeout(() => setHud(false), 1400);
    return () => clearTimeout(timer);
  }, [offset]);

  const update = useCallback(() => {
    const v = video.current;
    if (!v) return;
    const next = rowsAt(rows, v.currentTime - offset);
    setActive((cur) => (cur.length === next.length && cur.every((x, i) => x === next[i]) ? cur : next));
  }, [rows, offset]);

  useEffect(() => {
    update();
    if (!playing) return;
    let id = requestAnimationFrame(function loop() { update(); id = requestAnimationFrame(loop); });
    return () => cancelAnimationFrame(id);
  }, [playing, update]);

  const last = rowBefore(rows, now - offset);
  useEffect(() => { onRow(last); }, [last, onRow]);

  /** The picture inside the element (object-fit: contain leaves bars): subtitles belong on the picture. */
  const measure = useCallback(() => {
    const v = video.current;
    if (!v) return;
    const cw = v.clientWidth, ch = v.clientHeight, vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) { setFrame({ left: 0, top: 0, width: cw, height: ch }); return; }
    const k = Math.min(cw / vw, ch / vh);
    setFrame({ left: (cw - vw * k) / 2, top: (ch - vh * k) / 2, width: vw * k, height: vh * k });
  }, []);

  useEffect(() => {
    const v = video.current!;
    const observer = new ResizeObserver(measure);
    observer.observe(v);
    return () => {
      observer.disconnect();
      if (useWatch.getState().url === url) useWatch.getState().set({ time: v.currentTime });
      if (document.fullscreenElement) void exitFullscreen();
    };
  }, [measure, url]);

  useEffect(() => {
    const onChange = () => {
      setFull(!!document.fullscreenElement && document.fullscreenElement === box.current);
      // Esc leaves the element's full screen; the app window follows.
      if (!document.fullscreenElement) void exitFullscreen();
      requestAnimationFrame(measure);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [measure]);

  // No sound after a few seconds of playing: the audio track is in a format the engine does not decode (AC3, DTS…).
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      const v = video.current as (HTMLVideoElement & { webkitAudioDecodedByteCount?: number }) | null;
      if (v && v.webkitAudioDecodedByteCount === 0 && !v.muted) setProblem((p) => p ?? 'noSound');
    }, 3000);
    return () => clearTimeout(timer);
  }, [playing]);

  const toggle = () => {
    const v = video.current;
    if (!v || problem === 'error') return;
    if (v.paused) void v.play().catch(() => undefined); else v.pause();
  };
  const seek = (time: number) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.min(Math.max(0, time), v.duration || Infinity);
    setNow(v.currentTime);
  };
  /** The previous or the next line (a line that has been on screen for over a second starts again first). */
  const jump = (dir: -1 | 1) => {
    const v = video.current;
    if (!v || !rows.length) return;
    const at = v.currentTime - offset;
    const cur = rowBefore(rows, at);
    const i = dir > 0 ? rowBefore(rows, at + 0.05) + 1 : cur >= 0 && at - rows[cur].start > 1 ? cur : cur - 1;
    if (i >= 0 && i < rows.length) seek(rows[i].start + offset + 0.01);
  };
  const toggleFull = () => {
    if (document.fullscreenElement) void exitFullscreen();
    else if (box.current) void enterFullscreen(box.current);
  };
  const toggleMute = () => { const v = video.current; if (v) v.muted = !v.muted; };
  const nudge = (d: number) => useWatch.getState().set({ offset: Math.round((useWatch.getState().offset + d) * 1000) / 1000 });

  useImperativeHandle(handle, () => ({ seek }));

  // Space — pause, arrows — 5 s, Shift + arrows — previous/next line, F — full screen, M — sound.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest('input:not([type="range"]), textarea, select, [contenteditable="true"]')) return;
      const v = video.current;
      if (!v) return;
      const act: Record<string, () => void> = {
        Space: toggle, KeyK: toggle, KeyF: toggleFull, KeyM: toggleMute,
        // As in VLC: G — subtitles earlier, H — later.
        KeyG: () => nudge(-OFFSET_STEP), KeyH: () => nudge(OFFSET_STEP),
        ArrowLeft: () => (e.shiftKey ? jump(-1) : seek(v.currentTime - 5)),
        ArrowRight: () => (e.shiftKey ? jump(1) : seek(v.currentTime + 5)),
      };
      const fn = act[e.code];
      if (!fn) return;
      e.preventDefault();
      fn();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const parts = active.flatMap((i) => partsOf(rows[i]));

  return (
    <div ref={box} className={s.box} data-full={full || undefined}>
      <div className={s.picture}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); openVideo(Array.from(e.dataTransfer.files)); }}>
        <video
          ref={video} className={s.video} src={url} preload="metadata" playsInline
          onClick={toggle} onDoubleClick={toggleFull}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            setDuration(v.duration);
            if (resumeAt.current > 0 && resumeAt.current < v.duration) v.currentTime = resumeAt.current;
            measure();
            if (!v.videoWidth) setProblem('noPicture');
          }}
          onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
          onSeeked={(e) => { setNow(e.currentTarget.currentTime); update(); }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => setProblem('error')}
          onVolumeChange={(e) => { setMuted(e.currentTarget.muted); setVolume(e.currentTarget.volume); }}
        />
        {frame && (
          <div className={s.overlay} data-paused={!playing || undefined}
            style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height, ['--sub-scale' as string]: scale }}>
            <SubtitleLayer parts={parts} look={look} />
          </div>
        )}
        {hud && <div className={s.hud} role="status">{t('watch.hud', { n: t('watch.seconds', { n: signed(offset, lang) }) })}</div>}
        {problem === 'error' && (
          <div className={s.problem} role="alert"><Icon name="alertCircle" size={22} /><p>{t('watch.error', { name })}</p></div>
        )}
        {(problem === 'noPicture' || problem === 'noSound') && (
          <div className={s.notice} role="status">
            <Icon name="alert" size={14} /><span className="grow">{t(problem === 'noPicture' ? 'watch.noPicture' : 'watch.noSound')}</span>
            <button type="button" aria-label={t('action.close')} onClick={() => setProblem(null)}><Icon name="x" size={14} /></button>
          </div>
        )}
      </div>
      <div className={s.controls}>
        <button type="button" className={s.ctl} title={`${t('watch.prev')} (Shift + ←)`} aria-label={t('watch.prev')} onClick={() => jump(-1)}><Icon name="skipBack" size={16} /></button>
        <button type="button" className={`${s.ctl} ${s.play}`} title={`${playing ? t('watch.pause') : t('watch.play')} (${t('watch.space')})`} aria-label={playing ? t('watch.pause') : t('watch.play')} onClick={toggle}>
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        <button type="button" className={s.ctl} title={`${t('watch.next')} (Shift + →)`} aria-label={t('watch.next')} onClick={() => jump(1)}><Icon name="skipForward" size={16} /></button>
        <span className={s.clock}>{clock(now)} / {clock(duration)}</span>
        <input type="range" className={s.seek} min={0} max={duration || 0} step={0.1} value={Math.min(now, duration || 0)}
          aria-label={t('watch.seek')} onChange={(e) => seek(Number(e.target.value))} />
        <button type="button" className={s.ctl} title={`${muted ? t('watch.unmute') : t('watch.mute')} (M)`} aria-label={muted ? t('watch.unmute') : t('watch.mute')} onClick={toggleMute}>
          <Icon name={muted || volume === 0 ? 'volumeOff' : 'volume'} size={16} />
        </button>
        <input type="range" className={s.volume} min={0} max={1} step={0.05} value={muted ? 0 : volume} aria-label={t('watch.volume')}
          onChange={(e) => { const v = video.current; if (v) { v.volume = Number(e.target.value); v.muted = v.volume === 0; } }} />
        <button type="button" className={s.ctl} title={`${full ? t('watch.exitFullscreen') : t('watch.fullscreen')} (F)`} aria-label={full ? t('watch.exitFullscreen') : t('watch.fullscreen')} onClick={toggleFull}>
          <Icon name={full ? 'minimize' : 'maximize'} size={16} />
        </button>
      </div>
    </div>
  );
}
