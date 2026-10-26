import { useEffect, useMemo, useState } from 'react';
import { formatShortTime } from '@core/formats';
import { stripTags } from '@core/formats/tags';
import { plainText } from '@core/text/layout';
import { replaceWord } from '@core/text/spelling';
import { SpellCard } from '@features/spelling/SpellCard';
import { loadSuggestions, useSpellCheck, useSpelling, type SpellCheck } from '@features/spelling/store';
import { proofread, useJob } from '@features/translate/jobs';
import { useLlm, usesModelServer } from '@features/translate/providers';
import type { GridRow } from '@core/merge/grid';
import { checkQuality, fixAll, ISSUE_KINDS, issueFixSet, SEVERITY, type Issue, type IssueKind, type QaInput } from '@core/quality/check';
import { useFixAll } from '@features/fixAll/FixAllDialog';
import { Stage } from '@features/preview/Stage';
import { colorIndex, useRows, useTextOf } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { useT } from '@shared/i18n';
import { Button, Chip, Icon, LangBadge, uiClass } from '@shared/ui';
import s from './QualityScreen.module.css';

const PAGE = 150;

/** The dictionary's suggestions for the suspected words of one line: a click puts one in; or the word is right. */
function TypoFixes({ spell, trackId, rowKey, text }: { spell: SpellCheck; trackId: string; rowKey: string; text: string }) {
  const t = useT();
  const lang = spell.langOf(trackId)!;
  const tokens = [...new Map(text.split('\n').flatMap((l) => spell.line(trackId, plainText(l))).map((tk) => [tk.key, tk])).values()];
  const suggestions = useSpelling((x) => x.suggestions[lang.split('-')[0]]);
  const keys = tokens.map((tk) => tk.key).join('|');
  useEffect(() => { void loadSuggestions(lang, keys.split('|').filter(Boolean)); }, [lang, keys]);
  const st = useProject.getState();
  return (
    <div className={s.typos} onClick={(e) => e.stopPropagation()}>
      {tokens.map((tk) => (
        <div key={tk.key} className={s.typo}>
          <span className={s.typoWord}>{tk.word}</span>
          <Icon name="arrowRight" size={12} />
          {!suggestions?.[tk.key]
            ? <span className="faint">{t('spell.lookingShort')}</span>
            : suggestions[tk.key].length
              ? suggestions[tk.key].slice(0, 4).map((sug) => (
                <Button key={sug} size="sm" variant="soft" onClick={() => st.editText(trackId, rowKey, replaceWord(text, tk.word, sug))}>{sug}</Button>
              ))
              : <span className="faint">{t('spell.none')}</span>}
          <Button size="sm" variant="ghost" icon="plus" title={t('spell.ignoreHint')} onClick={() => st.ignoreWord(lang, tk.key)}>{t('spell.ignoreShort')}</Button>
        </div>
      ))}
    </div>
  );
}

/**
 * Quality check of what will be exported. Issues are grouped by kind; most have an automatic fix
 * (one, a whole group, or everything at once) — all of them can be undone.
 */
export function QualityScreen() {
  const t = useT();
  const st = useProject();
  const { tracks, referenceId, qa, glossary, run, order, look } = st;
  const rows = useRows();
  const textOf = useTextOf();
  const [trackFilter, setTrackFilter] = useState<string>('all');
  const [kind, setKind] = useState<IssueKind | null>(null);
  const [selected, setSelected] = useState<Issue | null>(null);
  const [shown, setShown] = useState(PAGE);

  const spell = useSpellCheck();
  const jobBusy = useJob((j) => j.running);
  const model = usesModelServer(useLlm());
  const input: QaInput = useMemo(() => ({ rows, tracks, textOf, settings: qa, glossary, typos: spell?.words }), [rows, tracks, textOf, qa, glossary, spell]);
  const all = useMemo(() => (run ? checkQuality(input) : []), [run, input]);
  const issues = useMemo(() => all.filter((i) => trackFilter === 'all' || !i.trackId || i.trackId === trackFilter), [all, trackFilter]);
  const byKind = useMemo(() => {
    const m = new Map<IssueKind, Issue[]>();
    for (const i of issues) m.set(i.kind, [...(m.get(i.kind) ?? []), i]);
    return m;
  }, [issues]);
  const kinds = ISSUE_KINDS.filter((k) => byKind.has(k));
  const current = kind && byKind.has(kind) ? kind : kinds[0] ?? null;
  const list = current ? byKind.get(current)! : [];
  const rowByKey = useMemo(() => new Map(rows.map((r) => [r.key, r])), [rows]);
  const trackFilterSet = trackFilter === 'all' ? undefined : new Set([trackFilter]);
  const fixable = issues.filter((i) => i.fix).length;
  const colors = Object.fromEntries(tracks.map((x) => [x.id, colorIndex(tracks, referenceId, x.id)]));
  const byId = new Map(tracks.map((x) => [x.id, x]));

  if (!run) return <div className={s.emptyScreen}>{t('quality.needRun')}</div>;

  const count = (sev: 'error' | 'warn' | 'info') => issues.filter((i) => SEVERITY[i.kind] === sev).length;
  const applyIssue = (i: Issue) => {
    if (!i.fix) return;
    st.applyFixes(issueFixSet(i));
    setSelected(null);
  };
  const applyKinds = (ks: IssueKind[]) => {
    const fixes = fixAll(input, new Set(ks), trackFilterSet);
    st.applyFixes(fixes);
    st.showToast(t('quality.applied', { n: fixes.texts.length + fixes.timing.length + fixes.splits.length }));
    setSelected(null);
  };
  const show = (rowKey: string) => { st.select(rowKey); st.setTab('align'); };

  const preview = selected ?? list[0] ?? null;
  const previewRow = preview ? rowByKey.get(preview.rowKey) : undefined;
  const ordered = order.filter((id) => byId.has(id));
  const partsOf = (row: GridRow, override?: { trackId: string; text: string }) =>
    ordered.map((id) => ({ text: override?.trackId === id ? override.text : textOf(row, id), dir: byId.get(id)!.dir, lang: byId.get(id)!.lang }));

  return (
    <div className={s.screen}>
      <header className={s.head}>
        <div className={s.title}>
          <h2 className={s.h}>{t('quality.title')}</h2>
          <p className="muted">{t('quality.hint')}</p>
        </div>
        <div className={s.summary}>
          {count('error') > 0 && <Chip tone="bad" icon="alertCircle">{t('quality.errors', { n: count('error') })}</Chip>}
          {count('warn') > 0 && <Chip tone="warn" icon="alert">{t('quality.warnings', { n: count('warn') })}</Chip>}
          {count('info') > 0 && <Chip>{t('quality.infos', { n: count('info') })}</Chip>}
          {!issues.length && <Chip tone="ok" icon="checkCircle">{t('quality.none')}</Chip>}
        </div>
        <div className={s.settings}>
          <label><span className={uiClass.label}>{t('quality.settings.line')}</span>
            <input className={uiClass.input} type="number" min={10} max={80} value={qa.maxLineChars} onChange={(e) => st.setQa({ maxLineChars: Math.max(10, Number(e.target.value) || 42) })} /></label>
          <label><span className={uiClass.label}>{t('quality.settings.cps')}</span>
            <input className={uiClass.input} type="number" min={5} max={40} value={qa.maxCps} onChange={(e) => st.setQa({ maxCps: Math.max(5, Number(e.target.value) || 20) })} /></label>
          <label><span className={uiClass.label}>{t('quality.settings.min')}</span>
            <input className={uiClass.input} type="number" min={0.3} max={3} step={0.1} value={qa.minDuration} onChange={(e) => st.setQa({ minDuration: Math.max(0.3, Number(e.target.value) || 0.8) })} /></label>
        </div>
        <Button variant="primary" icon="wand" onClick={() => useFixAll.getState().setOpen(true)} title={t('quality.fixAll', { n: fixable })}>{t('fixAll.button')}</Button>
      </header>

      <div className={s.filter}>
        <button type="button" aria-pressed={trackFilter === 'all'} onClick={() => setTrackFilter('all')}>{t('quality.allTracks')}</button>
        {tracks.map((tr) => (
          <button key={tr.id} type="button" aria-pressed={trackFilter === tr.id} onClick={() => setTrackFilter(tr.id)} title={tr.fileName}>
            <LangBadge lang={tr.lang} color={colors[tr.id]} />
            <span className="ell">{tr.fileName}</span>
          </button>
        ))}
      </div>

      <div className={s.body}>
        <nav className={s.groups} aria-label={t('quality.title')}>
          {kinds.map((k) => (
            <button key={k} type="button" className={s.group} aria-current={k === current || undefined} data-sev={SEVERITY[k]}
              onClick={() => { setKind(k); setSelected(null); setShown(PAGE); }}>
              <span className={s.sevDot} />
              <span className="grow ell">{t(`quality.kind.${k}`)}</span>
              <span className={s.groupCount}>{byKind.get(k)!.length}</span>
            </button>
          ))}
          {!kinds.length && <p className={s.allGood}><Icon name="checkCircle" />{t('quality.none')}</p>}
          <SpellCard />
        </nav>

        <section className={s.list}>
          {current && (
            <div className={s.listHead}>
              <div className="grow">
                <b>{t(`quality.kind.${current}`)}</b>
                <p>{t(`quality.note.${current}`)}</p>
              </div>
              {list.some((i) => i.fix) && (
                <Button variant="soft" icon="wand" onClick={() => applyKinds([current])}>{t('quality.fixGroup', { n: list.filter((i) => i.fix).length })}</Button>
              )}
              {current === 'missing' && <Button variant="soft" icon="sparkles" onClick={() => st.setTab('translate')}>{t('quality.translate')}</Button>}
              {current === 'spelling' && (
                <div className={s.headActions}>
                  <Button variant="soft" icon="sparkles" disabled={!model || jobBusy} title={model ? undefined : t('proof.needModel')} onClick={() => void proofread(true)}>
                    {t('proof.suspects', { n: list.length })}
                  </Button>
                  <Button variant="ghost" icon="sparkles" disabled={!model || jobBusy} title={model ? t('proof.allHint') : t('proof.needModel')} onClick={() => void proofread(false)}>
                    {t('proof.all')}
                  </Button>
                </div>
              )}
            </div>
          )}
          {list.slice(0, shown).map((i) => {
            const row = rowByKey.get(i.rowKey);
            if (!row) return null;
            const track = i.trackId ? byId.get(i.trackId) : undefined;
            const text = track ? textOf(row, track.id) : '';
            // Tags are shown only where they are the problem.
            const shown = (line: string) => (i.kind === 'tags' ? line : stripTags(line));
            const active = preview === i;
            return (
              <article key={`${i.kind}|${i.rowKey}|${i.trackId ?? ''}`} className={s.item} aria-selected={active} onClick={() => setSelected(i)}>
                <div className={s.itemMeta}>
                  <span className="mono">{formatShortTime(row.start)}</span>
                  {track && <LangBadge lang={track.lang} color={colors[track.id]} />}
                  {i.info && Object.keys(i.info).length > 0 && <span className={s.msg}>{t(`quality.msg.${i.kind}`, i.info)}</span>}
                  {!i.fix && i.kind !== 'missing' && i.kind !== 'glossary' && i.kind !== 'spelling' && <Chip>{t('quality.manual')}</Chip>}
                </div>
                {track && text && (
                  <div className={s.texts} dir={track.dir}>
                    <span className={s.before} data-tr-lang={track.lang} data-tr-text={text}>{text.split('\n').map((l, n) => <span key={n}>{shown(l)}</span>)}</span>
                    {i.fix?.kind === 'text' && (
                      <>
                        <Icon name={track.dir === 'rtl' ? 'arrowLeft' : 'arrowRight'} size={14} />
                        <span className={s.after}>{i.fix.text ? i.fix.text.split('\n').map((l, n) => <span key={n}>{shown(l)}</span>) : <i>{t('quality.removed')}</i>}</span>
                      </>
                    )}
                    {i.fix?.kind === 'split' && (
                      <>
                        <Icon name={track.dir === 'rtl' ? 'arrowLeft' : 'arrowRight'} size={14} />
                        <span className={s.after}>
                          {(i.fix.parts[track.id]?.[0] ?? '').split('\n').filter(Boolean).map((l, n) => <span key={`a${n}`}>{shown(l)}</span>)}
                          <small className={s.cut} dir="ltr"><Icon name="scissors" size={12} />{t('quality.cutAt', { time: formatShortTime(i.fix.at) })}</small>
                          {(i.fix.parts[track.id]?.[1] ?? '').split('\n').filter(Boolean).map((l, n) => <span key={`b${n}`}>{shown(l)}</span>)}
                        </span>
                      </>
                    )}
                  </div>
                )}
                {i.fix?.kind === 'timing' && (
                  <div className={`${s.timing} mono`}>
                    {formatShortTime(row.start)}–{formatShortTime(row.end)} <Icon name="arrowRight" size={13} /> <b>{formatShortTime(i.fix.start)}–{formatShortTime(i.fix.end)}</b>
                  </div>
                )}
                {i.kind === 'spelling' && track && spell && <TypoFixes spell={spell} trackId={track.id} rowKey={row.key} text={text} />}
                <div className={s.itemActions}>
                  {i.fix && <Button size="sm" variant="primary" onClick={(e) => { e.stopPropagation(); applyIssue(i); }}>{t('quality.fix')}</Button>}
                  <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); show(i.rowKey); }}>{t('quality.show')}</Button>
                </div>
              </article>
            );
          })}
          {list.length > shown && <Button variant="ghost" onClick={() => setShown(shown + PAGE)}>{t('quality.more', { n: list.length - shown })}</Button>}
        </section>

        <aside className={s.side}>
          {previewRow && (
            <>
              <h3 className={s.sideH}>{t('quality.now')}</h3>
              <Stage parts={partsOf(previewRow)} look={look} time={previewRow.start} />
              {preview?.fix?.kind === 'text' && preview.trackId && (
                <>
                  <h3 className={s.sideH}>{t('quality.after')}</h3>
                  <Stage parts={partsOf(previewRow, { trackId: preview.trackId, text: preview.fix.text })} look={look} time={previewRow.start} />
                </>
              )}
              {preview?.fix?.kind === 'split' && ([0, 1] as const).map((n) => {
                const split = preview.fix as Extract<Issue['fix'], { kind: 'split' }>;
                return (
                  <div key={n}>
                    <h3 className={s.sideH}>{t(n === 0 ? 'quality.firstHalf' : 'quality.secondHalf')}</h3>
                    <Stage parts={ordered.map((id) => ({ text: split.parts[id]?.[n] ?? '', dir: byId.get(id)!.dir, lang: byId.get(id)!.lang }))} look={look} time={n === 0 ? previewRow.start : split.at} />
                  </div>
                );
              })}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
