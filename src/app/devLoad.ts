/**
 * Development helper: open the app with ?load=<url>,<url> to load sample files without drag-and-drop
 * (used for automated screenshots); `&tab=…` opens a screen, `&disputes=1` the dispute dialog.
 * The stores are exposed as `window.__sc` for scripted checks. Does nothing in production builds.
 */
import { useProject, type Tab } from '@features/project/store';
import { useJob } from '@features/translate/jobs';
import { useLlm } from '@features/translate/providers';
import { useI18n } from '@shared/i18n';

const TABS: Tab[] = ['files', 'align', 'translate', 'quality', 'watch', 'export'];
let started = false;

export async function loadDevFiles(): Promise<void> {
  if (!import.meta.env.DEV || started) return;
  started = true; // React's StrictMode runs effects twice in development
  const [burn, tools, audio] = await Promise.all([import('@features/video/burn'), import('@features/video/tools'), import('@features/watch/audioSync')]);
  (window as unknown as { __sc: unknown }).__sc = { useProject, useLlm, useI18n, useJob, burn, tools, audio };
  const params = new URLSearchParams(location.search);
  const param = params.get('load');
  if (!param) return;
  const files: File[] = [];
  for (const url of param.split(',')) {
    const res = await fetch(url);
    if (!res.ok) continue;
    files.push(new File([await res.blob()], decodeURIComponent(url.split('/').pop() ?? 'file.srt')));
  }
  const st = useProject.getState();
  st.tracks.forEach((tr) => st.removeTrack(tr.id));
  useProject.setState({ edits: {}, machine: {}, notes: {}, timing: {}, timeShift: 0, timeScale: 1, glossary: [], filmNotes: '' });
  await useProject.getState().addFiles(files);
  if (useProject.getState().tracks.length >= 2) await useProject.getState().alignAll();
  useProject.setState({ past: [], future: [] });
  const tab = params.get('tab') as Tab | null;
  if (tab && TABS.includes(tab)) useProject.getState().setTab(tab);
  if (params.has('disputes')) useProject.getState().openDisputes(true);
}
