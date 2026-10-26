import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { splitParent, type GridRow } from '@core/merge/grid';
import { checkQuality, fixAll, issueFixSet, type IssueKind } from '@core/quality/check';
import { useFixAll } from '@features/fixAll/FixAllDialog';
import { colorIndex, defaultPreviewRow, editKey, makeTextOf, useRows } from '@features/project/selectors';
import { useProject } from '@features/project/store';
import { loadSuggestions, useSpellCheck, useSpelling } from '@features/spelling/store';
import { translateCell, useJob } from '@features/translate/jobs';
import { plainText } from '@core/text/layout';
import { replaceWord } from '@core/text/spelling';
import { translate, useI18n, useT } from '@shared/i18n';
import { Button, Chip, Icon } from '@shared/ui';
import s from './AlignScreen.module.css';
import { mapCauses, type CauseMap } from './causeText';
import { qaByRow } from './qaMarks';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { GridTable, type CellTarget, type GridHandle } from './GridTable';
import { Overview } from './Overview';
import { SidePanel } from './SidePanel';

export function AlignScreen() {
  const t = useT();
  const st = useProject();
  const { run, tracks, referenceId, edits, machine, timing, selectedKey, running, stale, removed } = st;
  const jobBusy = useJob((j) => j.running);
  const [menu, setMenu] = useState<{ target: CellTarget; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<{ rowKey: string; trackId: string } | null>(null);
  const [editingTime, setEditingTime] = useState<string | null>(null);
  const [view, setView] = useState<[number, number] | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<GridHandle>(null);

  const reference = tracks.find((x) => x.id === referenceId) ?? null;
  const targets = useMemo(() => tracks.filter((x) => x.id !== referenceId), [tracks, referenceId]);
  const colors = useMemo(() => Object.fromEntries(tracks.map((x) => [x.id, colorIndex(tracks, referenceId, x.id)])), [tracks, referenceId]);
  const textOf = useMemo(() => makeTextOf(referenceId, edits), [referenceId, edits]);
  const editedKeys = useMemo(() => new Set(Object.keys(edits)), [edits]);
  const machineKeys = useMemo(() => new Set(Object.keys(machine)), [machine]);
  const timedKeys = useMemo(() => new Set(Object.keys(timing)), [timing]);
  const disputed = useMemo(() => Object.fromEntries((run?.tracks ?? []).map((tr) => [tr.trackId, new Set(tr.alignment.disputes.map((d) => d.cueId))])), [run]);
  const rows = useRows();
  const lang = useI18n((x) => x.lang);
  const causes: CauseMap = useMemo(
    () => (run ? mapCauses(run, rows, (key, params) => translate(lang, key, params)) : { byRow: new Map(), rowsOf: new Map() }),
    [run, rows, lang],
  );
  /** Rows marked red, in film order: for the overview strip and "go to the next cause". */
  const causeRows = useMemo(() => rows.filter((r) => causes.byRow.has(r.key)), [rows, causes]);
  // Quality errors and warnings, computed from deferred inputs so typing and scrolling never wait for the check.
  const spell = useSpellCheck();
  const suggestions = useSpelling((x) => x.suggestions);
  const qaInput = useDeferredValue(useMemo(() => ({ rows, tracks, textOf, settings: st.qa, glossary: st.glossary, typos: spell?.words }), [rows, tracks, textOf, st.qa, st.glossary, spell]));
  // The dictionary's suggestions for the words underlined in the cell the menu is open on.
  useEffect(() => {
    if (!menu || !spell) return;
    const lang = spell.langOf(menu.target.trackId);
    if (!lang) return;
    const text = makeTextOf(useProject.getState().referenceId, useProject.getState().edits)(menu.target.row, menu.target.trackId);
    void loadSuggestions(lang, text.split('\n').flatMap((l) => spell.line(menu.target.trackId, plainText(l)).map((tk) => tk.key)));
  }, [menu, spell]);
  const issues = useMemo(() => (run ? checkQuality(qaInput) : []), [run, qaInput]);
  const qa = useMemo(() => qaByRow(issues), [issues]);
  const qaCount = useMemo(() => [...qa.values()].reduce((n, m) => n + m.row.length + Object.values(m.cells).reduce((k, l) => k + l.length, 0), 0), [qa]);
  const selected = rows.find((r) => r.key === selectedKey) ?? null;
  // Without a selection the preview shows the first row where every language has text.
  const previewRow = selected ?? defaultPreviewRow(rows, tracks.map((tr) => tr.id), textOf);

  const scrollToRow = useCallback((key: string) => grid.current?.scrollToKey(key), []);
  const jumpTo = useCallback((time: number) => {
    const row = rows.reduce<GridRow | null>((best, r) => (!best || Math.abs(r.start - time) < Math.abs(best.start - time) ? r : best), null);
    if (row) { st.select(row.key); scrollToRow(row.key); }
  }, [rows, st, scrollToRow]);

  // Coming from another screen ("Show in table"): bring the selected row into view.
  const hasRun = !!run;
  useEffect(() => {
    const key = useProject.getState().selectedKey;
    if (key && hasRun) requestAnimationFrame(() => scrollToRow(key));
  }, [hasRun, scrollToRow]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const keyAt = (y: number) => (document.elementFromPoint(box.left + 80, y)?.closest('[data-key]') as HTMLElement | null)?.dataset.key;
    const first = rows.find((r) => r.key === keyAt(box.top + 40)), last = rows.find((r) => r.key === keyAt(box.bottom - 10));
    if (first && last) setView([first.start, last.end]);
  };

  const onEdit = useCallback((row: GridRow, trackId: string, text: string) => {
    const original = makeTextOf(referenceId, {})(row, trackId);
    st.editText(trackId, row.key, text === original ? null : text);
  }, [referenceId, st]);

  const onTime = useCallback((row: GridRow, start: number, end: number) => {
    const original = run?.grid.find((r) => r.key === row.key);
    const same = original && Math.abs(original.start - start) < 0.0005 && Math.abs(original.end - end) < 0.0005;
    st.setTiming(row.key, same ? null : { start, end });
  }, [run, st]);

  if (!run || !reference) {
    return <div className={s.emptyScreen}>{running ? t('align.running') : t('align.empty')}<Button variant="primary" icon="wand" disabled={running || tracks.length < 2} onClick={() => void st.alignAll()}>{t('action.alignAll')}</Button></div>;
  }

  const disputes = run.tracks.reduce((n, tr) => n + tr.alignment.disputes.length, 0);
  const causeCount = run.tracks.reduce((n, tr) => n + tr.causes.filter((c) => 'cueIds' in c).length, 0);
  /** The next red row after the selected one (wraps around). */
  const nextCause = () => {
    const from = selected?.start ?? -1;
    const row = causeRows.find((r) => r.start > from + 0.001) ?? causeRows[0];
    if (row) { st.select(row.key); scrollToRow(row.key); }
  };
  const pairs = rows.filter((r) => r.ref && targets.some((x) => r.cells[x.id]?.length)).length;
  const refOnly = rows.filter((r) => r.status === 'refOnly').length;
  const own = rows.filter((r) => r.status === 'own').length;
  const unchecked = Object.keys(machine).length;
  // Match figures of the first track that was really synchronised (translations just copy their source).
  const first = run.tracks.find((tr) => !tr.inherited)?.sync;

  const menuItems = (target: CellTarget): Array<MenuItem | 'sep'> => {
    const { row, trackId, cueId } = target;
    const items: Array<MenuItem | 'sep'> = [];
    const isRef = trackId === referenceId;
    const key = editKey(trackId, row.key);
    if (isRef && row.ref) items.push({ icon: 'trash', label: t('menu.removeRef'), danger: true, onClick: () => void st.removeCues(trackId, [row.ref!.id]) });
    if (!isRef && cueId !== undefined) {
      items.push({ icon: 'x', label: t('menu.removeExtra'), danger: true, onClick: () => void st.removeCues(trackId, [cueId]) });
      if (row.ref) {
        items.push({ icon: 'link', label: t('menu.anchor'), onClick: () => void st.anchor(trackId, cueId, row.ref!.id) });
        items.push({ icon: 'layers', label: t('menu.whole'), onClick: () => void st.resolve([{ trackId, cueId, resolution: { kind: 'whole', refId: row.ref!.id } }]) });
      }
      items.push({ icon: 'unlink', label: t('menu.own'), onClick: () => void st.resolve([{ trackId, cueId, resolution: { kind: 'own' } }]) });
    }
    // Quality issues of this cell (and of the row's timing) that have an automatic fix.
    const cellIssues = qa.get(row.key)?.cells[trackId] ?? [];
    const rowIssues = (qa.get(row.key)?.row ?? []).filter((i) => i.fix);
    const fixable = cellIssues.filter((i) => i.fix).length + rowIssues.length;
    if (fixable) {
      items.push('sep', {
        icon: 'wand', label: t('menu.fixIssues', { n: fixable }), onClick: () => {
          const all = [...cellIssues, ...rowIssues];
          // A cut row takes the cell's other fixes into its halves; otherwise text fixes and the row's new times.
          const cut = all.find((i) => i.fix?.kind === 'split');
          if (cut) { st.applyFixes(issueFixSet(cut)); return; }
          const kinds = new Set<IssueKind>(cellIssues.map((i) => i.kind));
          const texts = fixAll(qaInput, kinds, new Set([trackId])).texts.filter((f) => f.rowKey === row.key);
          const timed = all.find((i) => i.fix?.kind === 'timing');
          st.applyFixes({ texts, timing: timed ? issueFixSet(timed).timing : [], splits: [] });
        },
      });
    }
    // Possible typos: the dictionary's best suggestions, or "the word is right" (it goes into the project's dictionary).
    const lang = spell?.langOf(trackId);
    if (spell && lang) {
      const text = textOf(row, trackId);
      const typos = [...new Map(text.split('\n').flatMap((l) => spell.line(trackId, plainText(l))).map((tk) => [tk.key, tk])).values()].slice(0, 3);
      for (const tk of typos) {
        const list = suggestions[lang.split('-')[0]]?.[tk.key];
        items.push('sep');
        if (!list) items.push({ icon: 'refresh', label: t('spell.looking', { word: tk.word }), onClick: () => undefined });
        for (const sug of (list ?? []).slice(0, 3)) {
          items.push({ icon: 'check', label: t('spell.replace', { word: tk.word, to: sug }), onClick: () => st.editText(trackId, row.key, replaceWord(text, tk.word, sug)) });
        }
        if (list && !list.length) items.push({ icon: 'alert', label: t('spell.noSuggestions', { word: tk.word }), onClick: () => undefined });
        items.push({ icon: 'plus', label: t('spell.ignore', { word: tk.word }), onClick: () => st.ignoreWord(lang, tk.key) });
      }
    }
    items.push('sep', { icon: 'edit', label: t('menu.edit'), hint: '2×', onClick: () => setEditing({ rowKey: row.key, trackId }) });
    if (!jobBusy) items.push({ icon: 'sparkles', label: t('menu.translate'), onClick: () => void translateCell(row, trackId) });
    if (machine[key]) items.push({ icon: 'check', label: t('menu.accept'), onClick: () => st.editText(trackId, row.key, textOf(row, trackId)) });
    if (key in edits) items.push({ icon: 'undo', label: t('menu.resetText'), onClick: () => st.editText(trackId, row.key, null) });
    items.push('sep', { icon: 'clock', label: t('menu.editTime'), hint: '2×', onClick: () => setEditingTime(row.key) });
    if (timing[row.key]) items.push({ icon: 'undo', label: t('menu.resetTime'), onClick: () => st.setTiming(row.key, null) });
    if (splitParent(row.key)) items.push({ icon: 'link', label: t('menu.unsplit'), onClick: () => st.unsplit(row.key) });
    const removedCount = removed[trackId]?.length ?? 0;
    if (removedCount) items.push('sep', { icon: 'undo', label: t('menu.restore', { n: removedCount }), onClick: () => void st.restoreCues(trackId) });
    return items;
  };

  return (
    <div className={s.screen}>
      <div className={s.banner}>
        <div className={s.bannerStatus}>
          <span className={running ? `${s.ok} spin` : s.ok}><Icon name={running ? 'refresh' : 'checkCircle'} /></span>
          <b>{running ? t('align.running') : t('align.done')}</b>
          <Chip tone="ok">{t('align.pairs', { n: pairs.toLocaleString() })}</Chip>
          {causeCount > 0 && <Chip tone="bad" icon="alert" onClick={nextCause} title={t('align.nextCause')}>{t('align.causes', { n: causeCount })}</Chip>}
          {refOnly > 0 && <Chip>{t('align.refOnly', { n: refOnly })}</Chip>}
          {own > 0 && <Chip>{t('align.own', { n: own })}</Chip>}
          {unchecked > 0 && <Chip tone="accent" icon="sparkles" title={t('translate.machine')}>{t('align.unchecked', { n: unchecked })}</Chip>}
          {qaCount > 0 && <Chip tone="warn" icon="alert" onClick={() => st.setTab('quality')} title={t('align.issuesHint')}>{t('align.issues', { n: qaCount })}</Chip>}
          {(st.timeShift !== 0 || st.timeScale !== 1 || st.timeCuts.length > 0) && (
            <Chip icon="clock" onClick={() => st.setTab('watch')} title={t('align.shiftedHint')}>
              {st.timeScale !== 1 && `×${st.timeScale.toLocaleString(lang, { maximumFractionDigits: 5 })} `}
              {t('align.shifted', { n: `${st.timeShift >= 0 ? '+' : '−'}${Math.abs(st.timeShift).toLocaleString(lang, { maximumFractionDigits: 2 })}` })}
              {st.timeCuts.length > 0 && ` · ${t('align.cuts', { n: st.timeCuts.length })}`}
            </Chip>
          )}
        </div>
        <div className={s.bannerActions}>
          {stale && <span className={s.stale}>{t('align.stale')}</span>}
          <Button icon="refresh" disabled={running} onClick={() => void st.alignAll()}>{t('action.realign')}</Button>
          {disputes > 0 && <Button onClick={() => st.openDisputes(true)}>{t('action.resolve', { n: disputes })}<Icon name="arrowRight" /></Button>}
          <Button variant="primary" icon="wand" disabled={running} onClick={() => useFixAll.getState().setOpen(true)}>{t('fixAll.button')}</Button>
        </div>
      </div>
      <div className={s.overviewBar}>
        <span className={s.label}>{t('align.film')}</span>
        <Overview rows={rows} view={view} onJump={jumpTo} marks={causeRows} />
      </div>
      <div className={s.body}>
          <GridTable
            scroller={scroller}
            handle={grid}
            onScroll={onScroll}
            busy={running}
            rows={rows}
            reference={reference}
            targets={targets}
            colors={colors}
            disputed={disputed}
            textOf={textOf}
            editedKeys={editedKeys}
            machineKeys={machineKeys}
            timedKeys={timedKeys}
            causes={causes.byRow}
            qa={qa}
            notes={st.notes}
            selectedKey={selectedKey}
            onSelect={st.select}
            onMenu={(target, x, y) => setMenu({ target, x, y })}
            onEdit={onEdit}
            onTime={onTime}
            editing={editing}
            setEditing={setEditing}
            editingTime={editingTime}
            setEditingTime={setEditingTime}
          />
        <SidePanel run={run} selected={previewRow} tracks={tracks} colors={colors} textOf={textOf} rowsOf={causes.rowsOf}
          onShowRow={(key) => { st.select(key); scrollToRow(key); }} />
      </div>
      <div className={s.statusBar}>
        <span>{t('align.editHint')}</span>
        <div className="grow" />
        {first && <span>{t('align.match', { before: Math.round(first.matchBefore * 100), after: Math.round(first.matchAfter * 100) })}</span>}
        <span className="mono">{rows.length.toLocaleString()}{editedKeys.size ? ` · ✎ ${editedKeys.size}` : ''}{timedKeys.size ? ` · ⏱ ${timedKeys.size}` : ''}</span>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.target)} onClose={() => setMenu(null)} />}
    </div>
  );
}
