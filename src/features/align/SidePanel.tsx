import { useEffect, useState } from 'react';
import { isRemovableCause } from '@core/align/causes';
import type { GridRow } from '@core/merge/grid';
import type { Track } from '@core/model/types';
import type { RunOutput } from '@core/project';
import { Stage } from '@features/preview/Stage';
import { useProject } from '@features/project/store';
import { useT } from '@shared/i18n';
import { Button, Icon, LangBadge } from '@shared/ui';
import s from './AlignScreen.module.css';
import { causeKey, describeCause } from './causeText';

interface SidePanelProps {
  run: RunOutput;
  selected: GridRow | null;
  tracks: Track[];
  colors: Record<string, number>;
  textOf: (row: GridRow, trackId: string) => string;
  /** Cause key → its rows in film order. */
  rowsOf: Map<string, string[]>;
  onShowRow: (rowKey: string) => void;
}

/**
 * "Show" walks through the places of one cause: every click goes to the next one, after the last back to the first.
 * Clicking anywhere else forgets the position, so the next "Show" starts from the first place again.
 */
function useShowCursor(rowsOf: Map<string, string[]>, onShowRow: (rowKey: string) => void) {
  const [cursor, setCursor] = useState<{ key: string; index: number } | null>(null);
  useEffect(() => {
    if (!cursor) return;
    const reset = (e: PointerEvent) => {
      const own = e.target instanceof Element ? e.target.closest('[data-show-cause]') : null;
      if ((own as HTMLElement | null)?.dataset.showCause !== cursor.key) setCursor(null);
    };
    window.addEventListener('pointerdown', reset, true);
    return () => window.removeEventListener('pointerdown', reset, true);
  }, [cursor]);
  const show = (key: string) => {
    const list = rowsOf.get(key) ?? [];
    if (!list.length) return;
    const index = cursor?.key === key ? (cursor.index + 1) % list.length : 0;
    setCursor({ key, index });
    onShowRow(list[index]);
  };
  return { cursor, show };
}

export function SidePanel({ run, selected, tracks, colors, textOf, rowsOf, onShowRow }: SidePanelProps) {
  const t = useT();
  const order = useProject((st) => st.order);
  const look = useProject((st) => st.look);
  const removeCues = useProject((st) => st.removeCues);
  const { cursor, show } = useShowCursor(rowsOf, onShowRow);
  const byId = new Map(tracks.map((tr) => [tr.id, tr]));
  const parts = selected ? order.filter((id) => byId.has(id)).map((id) => ({ text: textOf(selected, id), dir: byId.get(id)!.dir, lang: byId.get(id)!.lang })) : [];
  const many = run.tracks.length > 1;

  return (
    <aside className={s.side}>
      <h3 className={s.sideH}>{t('side.preview')}</h3>
      <Stage parts={parts} look={look} time={selected?.start} />
      <h3 className={s.sideH}>{t('side.causes')}</h3>
      <div className={s.causes}>
        {run.tracks.every((tr) => !tr.causes.length) && <p className="muted">{t('side.noCauses')}</p>}
        {run.tracks.map((tr) => tr.causes.map((c, i) => {
          const { title, note } = describeCause(c, t);
          const removable = isRemovableCause(c);
          // Credits are surely extra; a stretch without a pair may be real dialogue the other translator skipped.
          const surelyExtra = c.kind === 'credits';
          const track = byId.get(tr.trackId);
          const key = causeKey(tr.trackId, i);
          const places = rowsOf.get(key)?.length ?? 0;
          const at = cursor?.key === key ? cursor.index + 1 : 0;
          return (
            <div key={key} className={s.cause}>
              {/* Red like the rows they mark in the table; corrected-automatically causes stay green. */}
              <span className={removable ? s.bad : s.ok}><Icon name={removable ? 'alert' : 'checkCircle'} /></span>
              <div className="grow">
                <b>{many && track && <LangBadge lang={track.lang} color={colors[track.id]} />} {title}</b>
                <span>{note}</span>
              </div>
              <div className={s.causeActions}>
                {places > 0 && (
                  <Button size="sm" variant="ghost" data-show-cause={key} onClick={() => show(key)} title={places > 1 ? t('cause.goToHint') : undefined}>
                    {at && places > 1 ? t('cause.goToN', { i: at, n: places }) : t('cause.goTo')}
                  </Button>
                )}
                {removable && <Button size="sm" variant={surelyExtra ? 'primary' : 'default'} onClick={() => void removeCues(tr.trackId, c.cueIds)}>{t('cause.removeAndRealign')}</Button>}
              </div>
            </div>
          );
        }))}
      </div>
      <p className={s.hint}>{t('side.causesHint')}</p>
    </aside>
  );
}
