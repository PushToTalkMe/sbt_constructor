import { memo, useEffect, useImperativeHandle, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Unit } from '@core/align/pair';
import { formatEditTime, formatShortTime, parseEditTime } from '@core/formats';
import { styledLines } from '@core/formats/tags';
import { splitParent, splitRoot, type GridRow } from '@core/merge/grid';
import type { Track } from '@core/model/types';
import { useT } from '@shared/i18n';
import { Icon, LangBadge } from '@shared/ui';
import { SEVERITY, type Issue } from '@core/quality/check';
import type { SpellToken } from '@core/text/spelling';
import { useSpellCheck, type SpellCheck } from '@features/spelling/store';
import s from './AlignScreen.module.css';
import type { RowCauses } from './causeText';
import { describeIssues, type RowQa } from './qaMarks';

export interface CellTarget {
  row: GridRow;
  trackId: string;
  cueId?: number;
}

interface TableProps {
  rows: GridRow[];
  reference: Track;
  targets: Track[];
  colors: Record<string, number>;
  disputed: Record<string, Set<number>>;
  textOf: (row: GridRow, trackId: string) => string;
  editedKeys: Set<string>;
  /** Edit keys translated by a model and not reviewed yet. */
  machineKeys: Set<string>;
  /** Row keys whose times were changed by hand. */
  timedKeys: Set<string>;
  /** Causes of mismatch per row key — marked red. */
  causes: Map<string, RowCauses>;
  /** Quality errors and warnings per row key — a small mark in the cell. */
  qa: Map<string, RowQa>;
  /** Edit key → why a model changed the line. */
  notes: Record<string, string>;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onMenu: (target: CellTarget, x: number, y: number) => void;
  onEdit: (row: GridRow, trackId: string, text: string) => void;
  onTime: (row: GridRow, start: number, end: number) => void;
  editing: { rowKey: string; trackId: string } | null;
  setEditing: (e: { rowKey: string; trackId: string } | null) => void;
  editingTime: string | null;
  setEditingTime: (rowKey: string | null) => void;
}

const lines = (text: string) => text.split('\n');

/** A visible line with its possible typos underlined. */
function marked(line: string, typos: readonly SpellToken[], hint: string) {
  if (!typos.length) return line;
  const out: ReactNode[] = [];
  let at = 0;
  for (const tk of typos) {
    out.push(line.slice(at, tk.start), <span key={tk.start} className={s.typo} title={hint}>{tk.word}</span>);
    at = tk.end;
  }
  out.push(line.slice(at));
  return out;
}

/**
 * Subtitle text as the viewer sees it: italics shown as italics, every other mark hidden;
 * words the spelling dictionary suspects are underlined.
 */
function Shown({ text, typos }: { text: string; typos?: (line: string) => SpellToken[] }) {
  const t = useT();
  return styledLines(text).map((l, i) => (
    <span key={i} className={s.line} style={l.italic ? { fontStyle: 'italic' } : undefined}>{typos ? marked(l.text, typos(l.text), t('spell.underline')) : l.text}</span>
  ));
}

function Gutter({ units, disputed, cause }: { units: Unit[]; disputed: boolean; cause?: string }) {
  if (!units.length) return <span className={s.none}>—</span>;
  if (cause) return <span className={s.bad} title={cause}><Icon name="alertCircle" /></span>;
  if (disputed) return <span className={s.bad}><Icon name="alert" /></span>;
  if (units.some((u) => u.line !== undefined)) return <span className={s.warn}><Icon name="scissors" /></span>;
  return <svg width="30" height="12" viewBox="0 0 30 12" aria-hidden="true"><path d="M3 6h24" className={s.linkLine} /><circle cx="3" cy="6" r="2.6" className={s.linkDot} /><circle cx="27" cy="6" r="2.6" className={s.linkDot} /></svg>;
}

/** Inline editor: Ctrl+Enter or leaving the field saves, Esc cancels. */
function Editor({ initial, dir, onDone }: { initial: string; dir: string; onDone: (text: string | null) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const finished = useRef(false);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (text: string | null) => {
    if (finished.current) return; // Esc may be followed by a blur while the field is removed
    finished.current = true;
    onDone(text);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(ref.current!.value); }
  };
  return <textarea ref={ref} className={s.editor} dir={dir} defaultValue={initial} rows={Math.max(2, lines(initial).length)} onKeyDown={onKey} onBlur={(e) => finish(e.target.value)} onClick={(e) => e.stopPropagation()} />;
}

/** Start and end of a row: Enter saves, Esc cancels, leaving both fields saves. Accepts "1:02:19,250", "19:40.6", "85". */
function TimeEditor({ start, end, onDone }: { start: number; end: number; onDone: (times: [number, number] | null) => void }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [a, setA] = useState(formatEditTime(start));
  const [b, setB] = useState(formatEditTime(end));
  const finished = useRef(false);
  const pa = parseEditTime(a), pb = parseEditTime(b);
  const valid = Number.isFinite(pa) && Number.isFinite(pb) && pb > pa;
  useEffect(() => { box.current?.querySelector('input')?.select(); }, []);
  const finish = (save: boolean) => {
    if (finished.current || (save && !valid)) return;
    finished.current = true;
    onDone(save ? [pa, pb] : null);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
  };
  const onBlur = (e: FocusEvent) => { if (!box.current?.contains(e.relatedTarget as Node | null)) finish(valid); };
  return (
    <div ref={box} className={s.timeEditor} onClick={(e) => e.stopPropagation()} onBlur={onBlur} data-invalid={!valid || undefined} title={valid ? undefined : t('align.timeInvalid')}>
      <input className="mono" value={a} onChange={(e) => setA(e.target.value)} onKeyDown={onKey} aria-label={t('align.timeStart')} autoFocus />
      <input className="mono" value={b} onChange={(e) => setB(e.target.value)} onKeyDown={onKey} aria-label={t('align.timeEnd')} />
    </div>
  );
}

interface RowProps extends Omit<TableProps, 'rows' | 'selectedKey' | 'editing' | 'editedKeys' | 'machineKeys' | 'timedKeys' | 'editingTime' | 'causes' | 'qa' | 'notes'> {
  row: GridRow;
  /** Same object between renders unless the alignment changed (memo compares it by identity). */
  causes?: RowCauses;
  qa?: RowQa;
  /** Track id → why a model changed this row's line. */
  machineNotes: Record<string, string>;
  selected: boolean;
  editingTrack: string | null;
  editingTime: boolean;
  timeEdited: boolean;
  /** Changes when this row's texts change, so memo re-renders it. */
  signature: string;
  edited: Set<string>;
  machine: Set<string>;
  /** Position in the virtual list: index (for measuring) and offset from the top of the rows. */
  index: number;
  top: number;
  measure: (el: HTMLElement | null) => void;
  /** Possible typos (null without a loaded dictionary). */
  spell: SpellCheck | null;
}

const Row = memo(function Row(props: RowProps) {
  const { row, reference, targets, colors, disputed, textOf, selected, onSelect, onMenu, onEdit, onTime, editingTrack, setEditingTime, setEditing, editingTime, timeEdited, edited, machine, causes, qa, machineNotes, index, top, measure, spell } = props;
  const causeCells = causes ? Object.values(causes.cells) : [];
  const t = useT();
  const typosOf = (trackId: string) => (spell?.langOf(trackId) ? (line: string) => spell.line(trackId, line) : undefined);
  /** Small mark of quality errors/warnings in a cell (or the time cell); the list is in its tooltip. */
  const qaMark = (issues: readonly Issue[] | undefined) => issues?.length
    ? <span className={issues.some((i) => SEVERITY[i.kind] === 'error') ? `${s.qaMark} ${s.qaError}` : s.qaMark} title={describeIssues(issues, t)}><Icon name="alert" size={12} /></span>
    : null;
  /** Our menu instead of the browser's; the innermost element handles it (a cue inside a cell, the cell, then the row). */
  const menu = (e: MouseEvent, trackId: string, cueId?: number) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect(row.key);
    onMenu({ row, trackId, cueId }, e.clientX, e.clientY);
  };
  const startEdit = (trackId: string) => setEditing({ rowKey: row.key, trackId });
  const mark = (trackId: string) => machine.has(trackId)
    ? <span className={s.machineMark} title={machineNotes[trackId] ? `${t('translate.machine')}\n${t('review.why')}: ${machineNotes[trackId]}` : t('translate.machine')}><Icon name="sparkles" size={12} /></span>
    : <span className={s.editedMark} title={t('align.textEdited')}><Icon name="edit" size={11} /></span>;
  const refText = textOf(row, reference.id);
  const ownTrack = row.ref ? undefined : targets.find((x) => row.cells[x.id]?.length);
  // Number, time and status columns open the menu of the row's own cue: the reference one, or the standalone cue.
  const rowMenu = (e: MouseEvent) => (ownTrack
    ? menu(e, ownTrack.id, row.cells[ownTrack.id][0]?.cueId)
    : menu(e, reference.id, row.ref?.id));
  return (
    <div ref={measure} data-index={index} style={{ transform: `translateY(${top}px)` }}
      className={s.row} data-key={row.key} data-status={row.status} data-cause={causeCells.length ? true : undefined}
      data-break={causes?.breaks.length ? true : undefined} aria-selected={selected} onClick={() => onSelect(row.key)} onContextMenu={rowMenu}>
      <div className={s.num}>
        {row.ref ? row.ref.id : ownTrack && <LangBadge lang={ownTrack.lang} color={colors[ownTrack.id]} />}
        {splitParent(row.key) && <small className="faint">{row.key.slice(splitRoot(row.key).length).replace(/~/g, '·')}</small>}
      </div>
      <div className={`${s.time} mono`} onDoubleClick={() => setEditingTime(row.key)} title={t('align.timeHint')}>
        {editingTime
          ? <TimeEditor start={row.start} end={row.end} onDone={(v) => { setEditingTime(null); if (v) onTime(row, v[0], v[1]); }} />
          : <>
            {formatShortTime(row.start)}<br />{formatShortTime(row.end)}
            {timeEdited && <span className={s.editedMark} title={t('align.timeEdited')}><Icon name="clock" size={11} /></span>}
            {splitParent(row.key) && <span className={s.editedMark} title={t('align.splitPart')}><Icon name="scissors" size={11} /></span>}
            {causes?.breaks.length ? <span className={s.breakMark} title={causes.breaks.join('\n')}><Icon name="alert" size={11} /></span> : null}
            {qa?.row.length ? <span className={qa.row.some((i) => SEVERITY[i.kind] === 'error') ? s.breakMark : `${s.breakMark} ${s.qaWarnInline}`} title={describeIssues(qa.row, t)}><Icon name="clock" size={11} /></span> : null}
          </>}
      </div>
      <div className={s.cell} dir={reference.dir} onDoubleClick={() => startEdit(reference.id)} onContextMenu={(e) => menu(e, reference.id, row.ref?.id)}>
        {editingTrack !== reference.id && qaMark(qa?.cells[reference.id])}
        {editingTrack === reference.id
          ? <Editor initial={refText} dir={reference.dir} onDone={(v) => { setEditing(null); if (v !== null) onEdit(row, reference.id, v); }} />
          : row.ref || refText
            ? <><span data-tr-lang={reference.lang} data-tr-text={refText}><Shown text={refText} typos={typosOf(reference.id)} /></span>{edited.has(reference.id) && mark(reference.id)}</>
            : <span className={s.empty}>{t('align.ownRow')}</span>}
      </div>
      {targets.map((tr) => {
        const units = row.cells[tr.id] ?? [];
        const isEdited = edited.has(tr.id);
        const text = textOf(row, tr.id);
        const cause = causes?.cells[tr.id];
        return [
          <div key={`${tr.id}g`} className={s.gutter} onContextMenu={(e) => menu(e, tr.id, units[0]?.cueId)}>
            <Gutter units={units} cause={cause} disputed={units.some((u) => disputed[tr.id]?.has(u.cueId))} />
          </div>,
          <div key={`${tr.id}c`} className={cause ? `${s.cell} ${s.causeCell}` : s.cell} dir={tr.dir}
            onDoubleClick={() => startEdit(tr.id)} onContextMenu={(e) => menu(e, tr.id, units[0]?.cueId)}>
            {editingTrack !== tr.id && qaMark(qa?.cells[tr.id])}
            {editingTrack === tr.id
              ? <Editor initial={text} dir={tr.dir} onDone={(v) => { setEditing(null); if (v !== null) onEdit(row, tr.id, v); }} />
              : isEdited
                ? <><span data-tr-lang={tr.lang} data-tr-text={text}><Shown text={text} typos={typosOf(tr.id)} /></span>{mark(tr.id)}</>
                : units.length
                  ? units.map((u, i) => (
                    <span key={i} className={s.unit} data-tr-lang={tr.lang} data-tr-text={u.text} onContextMenu={(e) => menu(e, tr.id, u.cueId)}>
                      <Shown text={u.text} typos={typosOf(tr.id)} />
                      <small dir="ltr" className={s.unitId}>#{u.cueId}{u.line !== undefined ? `·${u.line + 1}` : ''}</small>
                    </span>
                  ))
                  : <span className={s.empty}>{t('align.noPair')}</span>}
          </div>,
        ];
      })}
      <div className={s.status} title={causeCells.length ? causeCells.join('\n') : t(`status.${row.status}`)}>
        {causeCells.length ? <span className={s.bad}><Icon name="alert" /></span> : <>
          {row.status === 'ok' && <span className={s.ok}><Icon name="checkCircle" /></span>}
          {row.status === 'split' && <span className={s.okSoft}><Icon name="checkCircle" /></span>}
          {row.status === 'dispute' && <span className={s.bad}><Icon name="alertCircle" /></span>}
          {row.status === 'refOnly' && <span className={s.none}><Icon name="circle" /></span>}
          {row.status === 'own' && <span className={s.warn}><Icon name="circle" /></span>}
        </>}
      </div>
    </div>
  );
}, (a, b) => a.row === b.row && a.selected === b.selected && a.editingTrack === b.editingTrack && a.editingTime === b.editingTime
  && a.timeEdited === b.timeEdited && a.signature === b.signature && a.targets === b.targets && a.causes === b.causes
  && a.qa === b.qa && a.top === b.top && a.index === b.index && a.spell === b.spell);

/** What the screen can ask the table to do (it only renders the rows on screen, so rows are reached by key). */
export interface GridHandle {
  scrollToKey(key: string): void;
}

/** Height of the sticky header row; the list of rows starts below it. */
const HEAD_HEIGHT = 37;

/** A first guess of a row's height from its number of lines; the real height is measured once it is drawn. */
function estimateHeight(row: GridRow, refText: string, targetIds: readonly string[]): number {
  let lines = Math.max(2, refText.split('\n').length);
  for (const id of targetIds) {
    const units = row.cells[id] ?? [];
    lines = Math.max(lines, units.reduce((n, u) => n + u.text.split('\n').length + 0.7, 0));
  }
  return Math.round(15 + lines * 19);
}

/**
 * The aligned table. Only the rows in view (plus a margin) are rendered — a film has well over a thousand rows,
 * and drawing them all made switching to this screen and every re-alignment freeze the window.
 */
export function GridTable({ scroller, handle, onScroll, busy, ...props }: TableProps & {
  /** The scroll box (rendered here; the screen reads it to know which part of the film is in view). */
  scroller: RefObject<HTMLDivElement | null>;
  handle?: Ref<GridHandle>;
  onScroll?: () => void;
  /** Alignment is running: the old rows stay, dimmed. */
  busy?: boolean;
}) {
  const t = useT();
  const { rows, reference, targets, selectedKey, editing, editedKeys, machineKeys, timedKeys, editingTime, textOf, causes, qa, notes } = props;
  const spell = useSpellCheck();
  const columns =`56px 84px minmax(0, 1fr) ${targets.map(() => '38px minmax(0, 1fr)').join(' ')} 34px`;
  const ids = [reference.id, ...targets.map((x) => x.id)];
  const targetIds = targets.map((x) => x.id);
  const indexOf = useMemo(() => new Map(rows.map((r, i) => [r.key, i])), [rows]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => estimateHeight(rows[i], textOf(rows[i], reference.id), targetIds),
    getItemKey: (i) => rows[i].key,
    overscan: 8,
    scrollMargin: HEAD_HEIGHT,
  });
  useImperativeHandle(handle, () => ({
    scrollToKey(key: string) {
      const i = indexOf.get(key);
      if (i !== undefined) virtual.scrollToIndex(i, { align: 'center' });
    },
  }), [indexOf, virtual]);
  const items = virtual.getVirtualItems();
  // The scroll box lives here, not in the screen: React attaches a parent's ref only after its children's effects,
  // and the virtualizer looks for the scroll box in its first effect.
  return (
    <div className={s.scroller} ref={scroller} onScroll={onScroll} data-busy={busy || undefined}>
    <div className={s.table} style={{ ['--cols' as string]: columns }}>
      <div className={s.head}>
        <div>{t('align.col.num')}</div>
        <div>{t('align.col.time')}</div>
        <div className={s.headTrack}><LangBadge lang={reference.lang} color={1} /><span className="ell">{reference.fileName}</span><span className="faint">· {t('align.reference')}</span></div>
        {targets.map((tr) => [
          <div key={`${tr.id}g`} />,
          <div key={`${tr.id}c`} className={s.headTrack}><LangBadge lang={tr.lang} color={props.colors[tr.id]} /><span className="ell">{tr.fileName}</span></div>,
        ])}
        <div />
      </div>
      <div className={s.rows} style={{ height: virtual.getTotalSize() }}>
        {items.map((item) => {
          const row = rows[item.index];
          const edited = new Set<string>(), machine = new Set<string>();
          const machineNotes: Record<string, string> = {};
          for (const id of ids) {
            const key = `${id}|${row.key}`;
            if (editedKeys.has(key)) edited.add(id);
            if (machineKeys.has(key)) machine.add(id);
            if (notes[key]) machineNotes[id] = notes[key];
          }
          const signature = [...edited].map((id) => `${id}${machine.has(id) ? '*' : ''}=${textOf(row, id)}${machineNotes[id] ? `#${machineNotes[id]}` : ''}`).join('\u0001');
          return (
            <Row
              key={row.key}
              {...props}
              row={row}
              index={item.index}
              top={item.start - HEAD_HEIGHT}
              measure={virtual.measureElement}
              spell={spell}
              selected={row.key === selectedKey}
              editingTrack={editing?.rowKey === row.key ? editing.trackId : null}
              editingTime={editingTime === row.key}
              timeEdited={timedKeys.has(row.key)}
              causes={causes.get(row.key)}
              qa={qa.get(row.key)}
              machineNotes={machineNotes}
              signature={signature}
              edited={edited}
              machine={machine}
            />
          );
        })}
      </div>
    </div>
    </div>
  );
}
