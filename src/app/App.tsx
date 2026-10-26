import { useEffect, useRef, useState, useTransition } from 'react';
import { AlignScreen } from '@features/align/AlignScreen';
import { DisputesDialog } from '@features/disputes/DisputesDialog';
import { EmbeddedDialog } from '@features/embedded/EmbeddedDialog';
import { ExportScreen } from '@features/export/ExportScreen';
import { FixAllDialog } from '@features/fixAll/FixAllDialog';
import { HoverTranslate } from '@features/hoverTranslate/HoverTranslate';
import { ImportScreen } from '@features/import/ImportScreen';
import { ProjectMenu } from '@features/project/ProjectMenu';
import { useProject, type Tab } from '@features/project/store';
import { QualityScreen } from '@features/quality/QualityScreen';
import { startSpelling } from '@features/spelling/store';
import { JobIndicator } from '@features/translate/JobIndicator';
import { TranslateScreen } from '@features/translate/TranslateScreen';
import { BurnIndicator } from '@features/video/BurnCard';
import { WatchScreen } from '@features/watch/WatchScreen';
import { useI18n, useT } from '@shared/i18n';
import { Button, Icon } from '@shared/ui';
import { ConfirmHost } from '@shared/ui/Confirm';
import s from './App.module.css';
import { applySavedTheme, currentTheme, toggleTheme } from './theme';
import { loadDevFiles } from './devLoad';

applySavedTheme();

const TABS: Tab[] = ['files', 'align', 'translate', 'quality', 'watch', 'export'];
/** Tabs that need loaded tracks. */
const NEEDS_TRACKS = new Set<Tab>(['align', 'quality', 'watch', 'export']);

/** Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y — but not while typing, where the field's own undo applies. */
function useUndoKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest('input, textarea, select, [contenteditable="true"]')) return;
      // e.code keeps the shortcut on the same key in any keyboard layout (Я = Z in Russian).
      const redo = e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey);
      if (e.code !== 'KeyZ' && !redo) return;
      e.preventDefault();
      const st = useProject.getState();
      void (redo ? st.redo() : st.undo());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/**
 * No browser context menu (Back, Reload, Inspect…) over the app: right click belongs to our own menus.
 * It stays in text fields and over selected text, where copy and paste are needed.
 */
function useNoBrowserMenu() {
  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest('input, textarea, [contenteditable="true"]')) return;
      if (window.getSelection()?.toString().trim()) return;
      e.preventDefault();
    };
    window.addEventListener('contextmenu', onMenu);
    return () => window.removeEventListener('contextmenu', onMenu);
  }, []);
}

/**
 * The screen to draw follows the chosen tab through a transition: the tab bar reacts at once, the new screen is
 * prepared in the background while the old one stays (dimmed), and the loading bar runs under the header.
 */
function useShownTab(tab: Tab): [Tab, boolean] {
  const [shown, setShown] = useState(tab);
  const [switching, startSwitch] = useTransition();
  useEffect(() => {
    if (tab !== shown) startSwitch(() => setShown(tab));
  }, [tab, shown]);
  return [shown, switching];
}

export function App() {
  const t = useT();
  const tab = useProject((st) => st.tab);
  const setTab = useProject((st) => st.setTab);
  const [shownTab, switching] = useShownTab(tab);
  const running = useProject((st) => st.running);
  const loadingFiles = useProject((st) => st.loadingFiles);
  const busy = switching || running || loadingFiles;
  const notice = useProject((st) => st.notice);
  const toast = useProject((st) => st.toast);
  const dismissNotice = useProject((st) => st.dismissNotice);
  const hasTracks = useProject((st) => st.tracks.length > 0);
  const past = useProject((st) => st.past);
  const future = useProject((st) => st.future);
  const lang = useI18n((st) => st.lang);
  const setLang = useI18n((st) => st.setLang);
  const [theme, setTheme] = useState(currentTheme);
  useUndoKeys();
  useNoBrowserMenu();
  // On a phone the tabs scroll sideways: keep the open one in view.
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    tabsRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab]);

  // A saved project is aligned again on start (fast, and the result is not stored).
  useEffect(() => {
    startSpelling();
    void loadDevFiles().then(() => {
      const st = useProject.getState();
      if (st.tracks.length >= 2 && !st.run) void st.alignAll();
    });
  }, []);

  const lastDone = past[past.length - 1], lastUndone = future[future.length - 1];
  const undoTitle = lastDone ? t('history.undo', { action: t(lastDone.label) }) : t('history.nothingUndo');
  const redoTitle = lastUndone ? t('history.redo', { action: t(lastUndone.label) }) : t('history.nothingRedo');

  return (
    <div className={s.app}>
      <header className={s.top}>
        <div className={s.brand}><span className={s.logo}><Icon name="subs" size={15} /></span>{t('app.name')}</div>
        <nav ref={tabsRef} className={s.tabs} aria-label="SubConstructor">
          {TABS.map((id) => (
            <button key={id} type="button" className={s.tab} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}
              disabled={NEEDS_TRACKS.has(id) && !hasTracks}>
              {t(`tab.${id}`)}
            </button>
          ))}
        </nav>
        <div className="grow" />
        <ProjectMenu />
        <JobIndicator />
        <BurnIndicator />
        <div className={s.history}>
          <Button variant="ghost" iconOnly icon="undo" disabled={!lastDone} title={`${undoTitle} (Ctrl+Z)`} aria-label={undoTitle} onClick={() => void useProject.getState().undo()} />
          <Button variant="ghost" iconOnly icon="redo" disabled={!lastUndone} title={`${redoTitle} (Ctrl+Y)`} aria-label={redoTitle} onClick={() => void useProject.getState().redo()} />
        </div>
        <Button variant="ghost" size="sm" onClick={() => setLang(lang === 'ru' ? 'en' : 'ru')} title={t('lang.toggle')}>{lang === 'ru' ? 'EN' : 'RU'}</Button>
        <Button variant="ghost" iconOnly icon={theme === 'dark' ? 'sun' : 'moon'} title={t('theme.toggle')} aria-label={t('theme.toggle')} onClick={() => setTheme(toggleTheme())} />
        <div className={s.progress} data-active={busy || undefined} role="progressbar" aria-hidden={!busy} aria-label={t('common.loading')} />
      </header>
      {notice && (
        <div className={s.notice} role="status">
          <Icon name="alertCircle" /><span className="grow">{notice}</span>
          <Button variant="ghost" size="sm" iconOnly icon="x" aria-label={t('action.close')} onClick={dismissNotice} />
        </div>
      )}
      <main className={s.main} data-switching={switching || undefined} aria-busy={busy}>
        <div key={shownTab} className={s.screen}>
          {shownTab === 'files' && <ImportScreen />}
          {shownTab === 'align' && <AlignScreen />}
          {shownTab === 'translate' && <TranslateScreen />}
          {shownTab === 'quality' && <QualityScreen />}
          {shownTab === 'watch' && <WatchScreen />}
          {shownTab === 'export' && <ExportScreen />}
        </div>
      </main>
      {toast && <div className={s.toast} role="status">{toast}</div>}
      <DisputesDialog />
      <FixAllDialog />
      <EmbeddedDialog />
      <HoverTranslate />
      <ConfirmHost />
    </div>
  );
}
