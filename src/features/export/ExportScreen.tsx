import { useMemo, useState } from 'react';
import type { MergedLook } from '@core/merge/export';
import { Stage } from '@features/preview/Stage';
import { colorIndex, defaultPreviewRow, useRows, useTextOf } from '@features/project/selectors';
import { useProject, type ExportFiles } from '@features/project/store';
import { BurnCard } from '@features/video/BurnCard';
import { saveFiles } from '@platform/files';
import { useT } from '@shared/i18n';
import { Button, Icon, LangBadge, uiClass } from '@shared/ui';
import { buildFiles } from './buildFiles';
import s from './ExportScreen.module.css';

const LOOKS: MergedLook[] = ['stack', 'split', 'accent'];
const FILES: Array<keyof ExportFiles> = ['merged', 'ass', 'separate', 'vtt'];

export function ExportScreen() {
  const t = useT();
  const st = useProject();
  const { run, tracks, referenceId, order, look, exportFiles, exportEncoding, baseName, selectedKey, rtlMarks } = st;
  const textOf = useTextOf();
  const byId = new Map(tracks.map((tr) => [tr.id, tr]));
  const ordered = order.filter((id) => byId.has(id));
  const rows = useRows();
  const [saving, setSaving] = useState(false);
  // Preview: the selected row, or the first row where every language has text.
  const previewRow = rows.find((r) => r.key === selectedKey) ?? defaultPreviewRow(rows, ordered, textOf);
  const orderKey = ordered.join();
  const files = useMemo(
    () => (run ? buildFiles({ rows, tracks, order: orderKey.split(','), look, files: exportFiles, encoding: exportEncoding, baseName, textOf, rtlMarks }) : []),
    [run, rows, tracks, orderKey, look, exportFiles, exportEncoding, baseName, textOf, rtlMarks],
  );
  const hasRtl = tracks.some((tr) => tr.dir === 'rtl');

  const save = async () => {
    setSaving(true);
    try {
      const result = await saveFiles(files, t('export.saveTitle'));
      if (result.kind === 'saved') st.showToast(result.where ? t('export.saved', { n: result.count, where: result.where }) : t('export.savedCount', { n: result.count }));
    } catch (error) {
      st.notify(t('export.saveError', { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setSaving(false);
    }
  };

  if (!run) return <div className={s.empty}>{t('export.needRun')}</div>;

  const move = (id: string, dir: -1 | 1) => {
    const i = ordered.indexOf(id), j = i + dir;
    if (j < 0 || j >= ordered.length) return;
    const next = [...ordered];
    [next[i], next[j]] = [next[j], next[i]];
    st.setExport({ order: next });
  };
  const previewParts = previewRow ? ordered.map((id) => ({ text: textOf(previewRow, id), dir: byId.get(id)!.dir })) : [];
  // The big preview translates on hover; the small "look" buttons do not.
  const framedParts = previewRow ? ordered.map((id, i) => ({ ...previewParts[i], lang: byId.get(id)!.lang })) : [];

  return (
    <div className={s.screen}>
      <section className={s.main}>
        <div className={s.titleRow}>
          <div className="grow">
            <h2 className={s.h}>{t('export.title')}</h2>
            <p className="muted">{t('export.hint')}</p>
          </div>
          <Button variant="soft" icon="film" onClick={() => st.setTab('watch')}>{t('export.watch')}</Button>
        </div>
        <div className={s.frame}><Stage parts={framedParts} look={look} time={previewRow?.start} /></div>
        <BurnCard />
      </section>
      <aside className={s.panel}>
        <div className={uiClass.label}>{t('export.look')}</div>
        <div className={s.looks}>
          {LOOKS.map((l) => (
            <button key={l} type="button" className={s.look} aria-pressed={look === l} onClick={() => st.setExport({ look: l })}>
              <Stage parts={previewParts} look={l} />
              <b>{t(`export.look.${l}`)}</b>
            </button>
          ))}
        </div>

        <div className={uiClass.label}>{t('export.order')}</div>
        <div className={s.order}>
          {ordered.map((id, i) => {
            const tr = byId.get(id)!;
            return (
              <div key={id} className={s.orderRow}>
                <LangBadge lang={tr.lang} color={colorIndex(tracks, referenceId, id)} />
                <span className="ell grow" title={tr.fileName}>{tr.fileName}</span>
                <Button size="sm" variant="ghost" iconOnly icon="chevronUp" disabled={i === 0} aria-label={t('export.moveUp')} onClick={() => move(id, -1)} />
                <Button size="sm" variant="ghost" iconOnly icon="chevronDown" disabled={i === ordered.length - 1} aria-label={t('export.moveDown')} onClick={() => move(id, 1)} />
              </div>
            );
          })}
        </div>

        <div className={uiClass.label}>{t('export.files')}</div>
        <div>
          {FILES.map((f) => (
            <label key={f} className={s.check}>
              <input type="checkbox" checked={exportFiles[f]} onChange={(e) => st.setExport({ exportFiles: { ...exportFiles, [f]: e.target.checked } })} />
              <span><b>{t(`export.${f}`)}</b><small>{t(`export.${f}Note`)}</small></span>
            </label>
          ))}
          {hasRtl && (
            <label className={s.check}>
              <input type="checkbox" checked={rtlMarks} onChange={(e) => st.setExport({ rtlMarks: e.target.checked })} />
              <span><b>{t('export.rtlMarks')}</b><small>{t('export.rtlMarksNote')}</small></span>
            </label>
          )}
        </div>

        <label className={s.field}>
          <span className={uiClass.label}>{t('export.encoding')}</span>
          <select className={uiClass.select} value={exportEncoding} onChange={(e) => st.setExport({ exportEncoding: e.target.value as 'utf-8' | 'original' })}>
            <option value="utf-8">{t('export.encodingUtf8')}</option>
            <option value="original">{t('export.encodingOriginal')}</option>
          </select>
        </label>
        <label className={s.field}>
          <span className={uiClass.label}>{t('export.baseName')}</span>
          <input className={uiClass.input} value={baseName} onChange={(e) => st.setExport({ baseName: e.target.value })} />
          <small className="muted">{t('export.baseNameHint')}</small>
        </label>

        <ul className={s.fileList}>
          {files.map((f) => (
            <li key={f.name}><Icon name="file" size={14} /><span className="ell">{f.name}</span><span className="faint">{f.encoding}</span></li>
          ))}
        </ul>
        {files.filter((f) => f.unmappable).map((f) => (
          <p key={f.name} className={s.warn}><Icon name="alert" size={14} />{t('export.unmappable', { name: f.name, n: f.unmappable, enc: f.encoding })}</p>
        ))}
        <Button variant="primary" size="lg" icon="download" disabled={!files.length || saving} onClick={() => void save()}>
          {t('export.download', { n: files.length })}
        </Button>
      </aside>
    </div>
  );
}
