import { useState } from 'react';
import { isTauri } from '@platform/files';
import { useT } from '@shared/i18n';
import { Button, Icon, uiClass } from '@shared/ui';
import { PROVIDERS, listModels, useLlm } from './providers';
import s from './TranslateScreen.module.css';

/**
 * What translates: the built-in offline translator (default, no server) or a local model server —
 * address, model and a connection test for the latter.
 */
export function ModelCard() {
  const t = useT();
  const llm = useLlm();
  return (
    <section className={s.card}>
      <div className={s.cardHead}><Icon name="cpu" /><h2 className={s.h}>{t('translate.model.title')}</h2></div>
      <p className={s.lead}>{t('translate.hint')}</p>
      <span className={uiClass.label}>{t('translate.provider')}</span>
      <div className={s.providers}>
        {PROVIDERS.map((p) => (
          <button key={p.kind} type="button" className={s.provider} aria-pressed={llm.kind === p.kind} data-wide={p.kind === 'builtin' || undefined}
            onClick={() => llm.update({ kind: p.kind, url: p.defaultUrl, model: '' })}>
            <span className={s.dot} />
            {p.kind === 'builtin' ? <span>{t('translate.builtin')}<small>{t('translate.builtinNote')}</small></span> : p.name}
          </button>
        ))}
      </div>
      {llm.kind === 'builtin' ? <p className={s.note}><Icon name="shield" size={14} />{t('translate.builtinHint')}</p> : <ServerFields key={llm.kind} />}
    </section>
  );
}

/** Address, model, key and the connection test of a model server. */
function ServerFields() {
  const t = useT();
  const llm = useLlm();
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const test = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const list = await listModels(useLlm.getState(), AbortSignal.timeout(6000));
      setModels(list);
      if (!llm.model && list[0]) llm.update({ model: list[0] });
      setStatus({ ok: true, text: t('translate.ok', { n: list.length }) });
    } catch (error) {
      setStatus({ ok: false, text: t('translate.fail', { error: error instanceof Error ? error.message : String(error) }) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <label className={s.field}>
        <span className={uiClass.label}>{t('translate.url')}</span>
        <input className={`${uiClass.input} mono`} value={llm.url} onChange={(e) => llm.update({ url: e.target.value })} spellCheck={false} />
      </label>
      <div className={s.fieldRow}>
        <label className={s.field}>
          <span className={uiClass.label}>{t('translate.model')}</span>
          {models.length ? (
            <select className={uiClass.select} value={llm.model} onChange={(e) => llm.update({ model: e.target.value })}>
              {!models.includes(llm.model) && <option value={llm.model}>{llm.model || '—'}</option>}
              {models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          ) : (
            <input className={uiClass.input} value={llm.model} placeholder="qwen2.5:14b-instruct" spellCheck={false} onChange={(e) => llm.update({ model: e.target.value })} />
          )}
        </label>
        <label className={s.field} title={t('translate.batchHint')}>
          <span className={uiClass.label}>{t('translate.batch')}</span>
          <input className={uiClass.input} type="number" min={1} max={60} value={llm.batchSize}
            onChange={(e) => llm.update({ batchSize: Math.max(1, Math.min(60, Number(e.target.value) || 1)) })} />
        </label>
      </div>
      {llm.kind !== 'ollama' && (
        <label className={s.field}>
          <span className={uiClass.label}>{t('translate.apiKey')}</span>
          <input className={uiClass.input} type="password" value={llm.apiKey} autoComplete="off" onChange={(e) => llm.update({ apiKey: e.target.value })} />
        </label>
      )}
      <div className={s.row}>
        <Button variant="primary" icon="cpu" disabled={busy || !llm.url.trim()} onClick={() => void test()}>{t('translate.test')}</Button>
        {status && <span className={status.ok ? s.ok : s.fail}><Icon name={status.ok ? 'checkCircle' : 'alertCircle'} />{status.text}</span>}
      </div>
      <p className={s.note}><Icon name="shield" size={14} />{t(isTauri ? 'translate.local' : 'translate.cors')}</p>
    </>
  );
}
