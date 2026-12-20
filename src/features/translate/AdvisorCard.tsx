import { useCallback, useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { advise, GUIDE, modelSpec, placementFor, unifiedBudget, type Choice, type ModelId } from '@core/hardware/advice';
import { useProject } from '@features/project/store';
import { detectDevice, type DeviceGpu, type DeviceInfo } from '@platform/hardware';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon, uiClass } from '@shared/ui';
import { filmContext } from './jobs';
import { BASE_CONTEXT, listModels, PROVIDERS, pullModel, useLlm } from './providers';
import s from './TranslateScreen.module.css';

const OLLAMA_URL = PROVIDERS.find((p) => p.kind === 'ollama')!.defaultUrl;
const VRAM_CHOICES = [0, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 96];
const RAM_CHOICES = [8, 16, 32, 64, 128];

/** The device is asked once per session. */
let detection: Promise<DeviceInfo> | null = null;

/** A model being downloaded into Ollama (kept outside the card: the download goes on when the screen changes). */
interface PullState {
  model: string | null;
  share: number | null;
  status: string;
  error: string | null;
  controller: AbortController | null;
}
const usePull = create<PullState>(() => ({ model: null, share: null, status: '', error: null, controller: null }));

/** The strongest graphics card and the memory a model may use on it (GB); null when its memory is unknown. */
function graphicsBudget(device: DeviceInfo): { gpu: DeviceGpu | null; vram: number | null } {
  const cards = device.gpus.filter((g) => g.kind !== 'integrated');
  const unified = cards.find((g) => g.kind === 'unified');
  if (unified) return { gpu: unified, vram: device.ramGb ? unifiedBudget(device.ramGb) : null };
  const discrete = cards.filter((g) => g.vram.length).sort((a, b) => Math.min(...b.vram) - Math.min(...a.vram))[0];
  if (discrete) return { gpu: discrete, vram: Math.min(...discrete.vram) };
  const unknown = cards[0];
  return unknown ? { gpu: unknown, vram: null } : { gpu: device.gpus[0] ?? null, vram: 0 };
}

const isLocal = (url: string) => { try { return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(url).hostname); } catch { return true; } };
const installedHas = (list: readonly string[], id: string) => list.some((m) => m === id || m.startsWith(`${id}-`));

/**
 * Which model suits this computer: what it has (processor, memory, graphics card with its memory) and the model to
 * run on it — with one click to choose it or to download it into Ollama — plus a short guide for other computers.
 */
export function AdvisorCard() {
  const t = useT();
  const lang = useI18n((x) => x.lang);
  const llm = useLlm();
  const pull = usePull();
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [vramPick, setVramPick] = useState<number | null>(null);
  const [ramPick, setRamPick] = useState<number | null>(null);
  const [installed, setInstalled] = useState<string[] | null | 'checking'>('checking');
  const ollamaUrl = llm.kind === 'ollama' && llm.url.trim() ? llm.url.trim() : OLLAMA_URL;

  useEffect(() => {
    detection ??= detectDevice();
    let live = true;
    void detection.then((d) => { if (live) setDevice(d); });
    return () => { live = false; };
  }, []);

  // Is Ollama running here, and which models does it have?
  const refreshInstalled = useCallback(() => {
    setInstalled('checking');
    listModels({ kind: 'ollama', url: ollamaUrl, model: '', apiKey: '', batchSize: 20, context: 'wide' }, AbortSignal.timeout(2500))
      .then(setInstalled, () => setInstalled(null));
  }, [ollamaUrl]);
  useEffect(() => { refreshInstalled(); }, [refreshInstalled]);

  const detected = device ? graphicsBudget(device) : null;
  const vram = vramPick ?? detected?.vram ?? 0;
  const ram = ramPick ?? device?.ramGb ?? 16;
  // The whole film as context needs more memory: the picks count it in.
  const run = useProject((st) => st.run);
  const filmNotes = useProject((st) => st.filmNotes);
  const film = useMemo(() => (llm.context === 'film' && llm.kind !== 'builtin' && run ? filmContext() : null), [llm.context, llm.kind, run, filmNotes]);
  const extra = film?.size ? film.size - BASE_CONTEXT : 0;
  const advice = advise(vram, ram, extra);
  const current = llm.kind === 'ollama' ? modelSpec(llm.model) : undefined;
  const currentPlace = current ? placementFor(current, vram, ram, extra) : null;
  const gb = (n: number) => t('advisor.gb', { n: n.toLocaleString(lang, { maximumFractionDigits: 1 }) });
  const remote = llm.kind !== 'builtin' && llm.url.trim() && !isLocal(llm.url);
  const list = Array.isArray(installed) ? installed : [];

  const use = (model: ModelId | 'builtin') => {
    if (model === 'builtin') llm.update({ kind: 'builtin', url: '', model: '' });
    else llm.update({ kind: 'ollama', url: ollamaUrl, model });
  };
  const download = async (model: ModelId) => {
    if (usePull.getState().controller) return;
    const controller = new AbortController();
    usePull.setState({ model, share: null, status: '', error: null, controller });
    try {
      await pullModel(ollamaUrl, model, (share, status) => usePull.setState({ share, status }), controller.signal);
      usePull.setState({ model: null, controller: null });
      use(model);
      refreshInstalled();
      useProject.getState().showToast(t('advisor.pullDone', { model }));
    } catch (error) {
      usePull.setState({ controller: null, error: controller.signal.aborted ? null : error instanceof Error ? error.message : String(error), model: controller.signal.aborted ? null : model });
    }
  };
  const copy = (model: ModelId) => {
    void navigator.clipboard?.writeText(`ollama pull ${model}`).then(() => useProject.getState().showToast(t('advisor.copied', { cmd: `ollama pull ${model}` })));
  };

  const chosen = (model: ModelId | 'builtin') => (model === 'builtin' ? llm.kind === 'builtin' : llm.kind === 'ollama' && llm.model === model);

  /** One suggested model: name, size, how it runs, and what can be done with it. */
  const pick = (c: Choice, main: boolean) => {
    const spec = c.model === 'builtin' ? null : modelSpec(c.model)!;
    const has = spec ? installedHas(list, spec.id) : true;
    return (
      <div key={`${c.model}${c.role}`} className={main ? s.pickMain : s.pickAlt}>
        <div className={s.pickHead}>
          {!main && <span className={s.pickRole}>{t(`advisor.role.${c.role}`)}</span>}
          <b className={spec ? 'mono' : undefined}>{spec ? spec.id : t('advisor.builtin')}</b>
          {spec && <span className="faint">{gb(spec.sizeGb)}</span>}
          <span className={s.speed} data-speed={c.speed}>{t(`advisor.speed.${c.speed}`)}</span>
        </div>
        <small className="muted">
          {spec
            ? [t(`advisor.family.${spec.about ?? spec.family}`), c.placement && t(`advisor.place.${c.placement}`), spec.moe && t('advisor.moe')].filter(Boolean).join(' ')
            : t(vram > 0 ? 'advisor.builtinSmall' : 'advisor.builtinWhy')}
        </small>
        <div className={s.row}>
          {chosen(c.model)
            ? <span className={s.ok}><Icon name="checkCircle" size={14} />{t('advisor.chosen')}</span>
            : <Button size="sm" variant={main ? 'primary' : 'soft'} onClick={() => use(c.model)}>{t('advisor.use')}</Button>}
          {spec && (has && installed !== null
            ? <span className={s.ok}><Icon name="check" size={14} />{t('advisor.installed')}</span>
            : (
              <>
                <Button size="sm" variant="ghost" icon="download" disabled={!!pull.controller || installed === null} onClick={() => void download(spec.id)}
                  title={installed === null ? t('advisor.ollamaOff', { url: ollamaUrl }) : undefined}>
                  {t('advisor.pull')}
                </Button>
                <Button size="sm" variant="ghost" iconOnly icon="copy" title={t('advisor.copy', { cmd: `ollama pull ${spec.id}` })} aria-label={t('advisor.copy', { cmd: `ollama pull ${spec.id}` })} onClick={() => copy(spec.id)} />
              </>
            ))}
        </div>
      </div>
    );
  };

  const vendorNote = detected?.gpu && (vramPick === null)
    ? detected.gpu.kind === 'unified' ? 'advisor.note.unified'
      : detected.gpu.vendor === 'amd' ? 'advisor.note.amd'
        : detected.gpu.vendor === 'intel' && detected.gpu.kind === 'discrete' ? 'advisor.note.intel'
          : null
    : null;
  const row = GUIDE.reduce((a, b) => (Math.abs(b.vramGb - vram) < Math.abs(a.vramGb - vram) ? b : a));

  return (
    <section className={s.card}>
      <div className={s.cardHead}><Icon name="star" /><h2 className={s.h}>{t('advisor.title')}</h2></div>
      <p className={s.lead}>{t('advisor.lead')}</p>

      <div className={s.device}>
        <span className={uiClass.label}>{t('advisor.device')}</span>
        {!device ? <span className="muted">{t('advisor.detecting')}</span> : (
          <>
            {device.cpu && <div><Icon name="cpu" size={14} /><span>{device.cpu}{device.cores ? ` · ${t('advisor.threads', { n: device.cores })}` : ''}</span></div>}
            {!device.cpu && device.cores && <div><Icon name="cpu" size={14} /><span>{t('advisor.threads', { n: device.cores })}</span></div>}
            <div><Icon name="layers" size={14} /><span>{t('advisor.ram')}: {device.ramGb ? (device.ramAtLeast ? t('advisor.atLeast', { n: gb(device.ramGb) }) : gb(device.ramGb)) : '—'}</span></div>
            {device.gpus.length ? device.gpus.map((g, i) => (
              <div key={i}><Icon name="film" size={14} /><span>{g.name} — {
                g.kind === 'integrated' ? t('advisor.integrated')
                  : g.kind === 'unified' ? t('advisor.unified', { n: device.ramGb ? gb(unifiedBudget(device.ramGb)) : '?' })
                    : !g.vram.length ? t('advisor.vramUnknown')
                      : g.measured ? t('advisor.vram', { n: gb(g.vram[0]) })
                        : t('advisor.vramByName', { n: g.vram.map((v) => gb(v)).join(t('advisor.or')) })
              }{g.laptop ? ` · ${t('advisor.laptop')}` : ''}</span></div>
            )) : <div><Icon name="film" size={14} /><span>{t('advisor.noGpu')}</span></div>}
          </>
        )}
      </div>
      {device?.mobile && <p className={s.note}><Icon name="alert" size={14} />{t('advisor.phone')}</p>}
      {remote && <p className={s.note}><Icon name="globe" size={14} />{t('advisor.remote', { host: new URL(llm.url).host })}</p>}

      <div className={s.fieldRow2}>
        <label className={s.field}>
          <span className={uiClass.label}>{t('advisor.vramPick')}</span>
          <select className={uiClass.select} value={vramPick ?? ''} onChange={(e) => setVramPick(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">{t('advisor.auto', { v: detected?.vram === null || !detected ? '?' : detected.vram ? gb(detected.vram) : t('advisor.none') })}</option>
            {VRAM_CHOICES.map((v) => <option key={v} value={v}>{v ? gb(v) : t('advisor.none')}</option>)}
          </select>
        </label>
        <label className={s.field}>
          <span className={uiClass.label}>{t('advisor.ramPick')}</span>
          <select className={uiClass.select} value={ramPick ?? ''} onChange={(e) => setRamPick(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">{t('advisor.auto', { v: device?.ramGb ? gb(device.ramGb) : '?' })}</option>
            {RAM_CHOICES.map((v) => <option key={v} value={v}>{gb(v)}</option>)}
          </select>
        </label>
      </div>
      {detected && detected.vram === null && vramPick === null && <p className={s.note}><Icon name="alert" size={14} />{t('advisor.pickVram')}</p>}
      {extra > 0 && film && <p className={s.note}><Icon name="layers" size={14} />{t('advisor.filmContext', { n: Math.round(film.tokens / 1000).toLocaleString(lang) })}</p>}
      {current && (
        <p className={currentPlace === 'gpu' ? s.ok : s.note}>
          <Icon name={currentPlace === 'gpu' ? 'checkCircle' : 'alert'} size={14} />
          {t('advisor.current', { model: current.id, place: t(currentPlace ? `advisor.place.${currentPlace}` : 'advisor.place.none') })}
        </p>
      )}

      <span className={uiClass.label}>{t('advisor.best')}</span>
      {pick(advice.best, true)}
      {advice.more.length > 0 && <span className={uiClass.label}>{t('advisor.also')}</span>}
      {advice.more.map((c) => pick(c, false))}

      {pull.model && (
        <div className={s.pullBox}>
          {pull.error
            ? <span className={s.fail}><Icon name="alertCircle" size={14} />{t('advisor.pullFail', { model: pull.model, error: pull.error })}</span>
            : (
              <>
                <div className={s.row}>
                  <span className="grow">{t('advisor.pulling', { model: pull.model, p: pull.share === null ? '…' : `${Math.floor(pull.share * 100)}%` })}</span>
                  <Button size="sm" variant="ghost" icon="x" onClick={() => pull.controller?.abort()}>{t('action.cancel')}</Button>
                </div>
                <div className={s.bar}><span style={{ width: `${Math.round((pull.share ?? 0) * 100)}%` }} /></div>
              </>
            )}
        </div>
      )}
      <p className={s.note}>
        <Icon name={installed === null ? 'alert' : 'cpu'} size={14} />
        {installed === 'checking' ? t('advisor.ollamaChecking') : installed === null ? t('advisor.ollamaOff', { url: ollamaUrl }) : t('advisor.ollamaOn', { n: installed.length })}
      </p>
      {vendorNote && <p className={s.note}><Icon name="alert" size={14} />{t(vendorNote)}</p>}

      <details className={s.guide}>
        <summary>{t('advisor.guide')}</summary>
        <div className={s.guideList}>
          {GUIDE.map((g) => {
            const a = advise(g.vramGb, g.ramGb);
            const name = (c: Choice) => (c.model === 'builtin' ? t('advisor.builtinShort') : c.model);
            return (
              <div key={g.vram} className={s.guideRow} aria-current={g === row || undefined}>
                <div className={s.guideHead}>
                  <b>{g.vramGb ? t('advisor.vramRow', { v: g.vram }) : t('advisor.noCard')}</b>
                  <span className="faint">{t('advisor.ramRow', { v: g.ram })}</span>
                </div>
                <div className={s.guideModels}>
                  <span className={a.best.model === 'builtin' ? undefined : 'mono'}>{name(a.best)}</span>
                  {a.more.slice(0, 2).map((c) => <span key={c.model} className="mono faint">{name(c)}</span>)}
                </div>
                <small>{t('advisor.desktop')}: {g.desktop}</small>
                {g.laptop ? <small>{t('advisor.laptops')}: {g.laptop}</small> : null}
              </div>
            );
          })}
        </div>
        <ul className={s.guideNotes}>
          <li>{t('advisor.note.laptop')}</li>
          <li>{t('advisor.note.ram')}</li>
          <li>{t('advisor.note.moe')}</li>
          <li>{t('advisor.note.amdIntel')}</li>
          <li>{t('advisor.note.think')}</li>
          <li>{t('advisor.note.date')}</li>
        </ul>
      </details>
    </section>
  );
}
