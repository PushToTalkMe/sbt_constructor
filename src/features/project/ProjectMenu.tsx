import { useEffect, useRef, useState } from 'react';
import { useT } from '@shared/i18n';
import { Icon, type IconName } from '@shared/ui';
import { newProject, openProject, saveProject, useProjectFile } from './projectFile';
import s from './ProjectMenu.module.css';

/** Ctrl+S — save, Ctrl+Shift+S — save as, Ctrl+O — open (also while typing: the browser's own "save page" makes no sense here). */
function useProjectKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.code === 'KeyS') { e.preventDefault(); void saveProject(e.shiftKey); }
      else if (e.code === 'KeyO' && !e.shiftKey) { e.preventDefault(); void openProject(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The project file in the header: its name, a dot for unsaved changes, and New / Open / Save / Save as. */
export function ProjectMenu() {
  const t = useT();
  const place = useProjectFile((st) => st.place);
  const dirty = useProjectFile((st) => st.dirty);
  const busy = useProjectFile((st) => st.busy);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useProjectKeys();

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', key); };
  }, [open]);

  const name = place?.name.replace(/\.subproj$/i, '') ?? t('project.menu');
  const title = place ? `${place.path ?? place.name}${dirty ? ` — ${t('project.changed')}` : ''}` : t('project.unsaved');
  const item = (icon: IconName, label: string, keys: string | null, run: () => void) => (
    <button type="button" role="menuitem" onClick={() => { setOpen(false); run(); }}>
      <Icon name={icon} />{label}{keys && <small>{keys}</small>}
    </button>
  );

  return (
    <div ref={ref} className={s.wrap}>
      <button type="button" className={s.button} aria-haspopup="menu" aria-expanded={open} title={title} disabled={busy} onClick={() => setOpen((o) => !o)}>
        <Icon name="folder" size={16} />
        <span className={s.name}>{name}</span>
        {dirty && <span className={s.dot} aria-label={t('project.changed')} />}
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div className={s.menu} role="menu">
          <div className={s.where}>
            {place ? <><b>{place.name}</b>{place.path && <span title={place.path}>{place.path}</span>}</> : <b>{t('project.unsaved')}</b>}
            {dirty && place && <span className={s.changed}>{t('project.changed')}</span>}
          </div>
          {item('filePlus', t('project.new'), null, () => void newProject())}
          {item('folderOpen', t('project.open'), 'Ctrl+O', () => void openProject())}
          <hr />
          {item('save', t('project.save'), 'Ctrl+S', () => void saveProject())}
          {item('save', t('project.saveAs'), 'Ctrl+Shift+S', () => void saveProject(true))}
        </div>
      )}
    </div>
  );
}
