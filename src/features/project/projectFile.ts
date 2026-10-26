/**
 * The project as a file (.subproj): every track with its text, every decision and edit, the glossary and film notes,
 * the export settings, and the original bytes of the loaded files (so another encoding can still be chosen).
 * Plain JSON — nothing in it depends on this device; it opens the same in the browser, on Windows and on Android.
 */
import { create } from 'zustand';
import { openDocument, saveDocument, type DocumentPlace } from '@platform/files';
import { translate, useI18n, type MessageKey } from '@shared/i18n';
import { ask } from '@shared/ui/Confirm';
import { EMPTY_PROJECT, projectDataOf, useProject, withDefaults, type ProjectData } from './store';

export const PROJECT_EXT = 'subproj';
const FORMAT = 'subconstructor-project';
const VERSION = 1;
const FILTER = { name: 'SubConstructor', ext: PROJECT_EXT, accept: `.${PROJECT_EXT},application/json` };

export const isProjectFile = (f: File) => new RegExp(`\\.${PROJECT_EXT}$`, 'i').test(f.name);

// ---------------------------------------------------------------- the format

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function projectToText(data: ProjectData, raw: Record<string, Uint8Array>): string {
  const originals = Object.fromEntries(data.tracks.filter((t) => raw[t.id]).map((t) => [t.id, toBase64(raw[t.id])]));
  return JSON.stringify({ format: FORMAT, version: VERSION, app: 'SubConstructor 0.1', saved: new Date().toISOString(), project: data, originals });
}

export type ProjectFileProblem = 'notProject' | 'newer' | 'damaged';

export class ProjectFileError extends Error {
  constructor(readonly problem: ProjectFileProblem) { super(problem); this.name = 'ProjectFileError'; }
}

const isCue = (c: unknown) => {
  const x = c as Record<string, unknown>;
  return !!x && typeof x.id === 'number' && typeof x.start === 'number' && typeof x.end === 'number' && typeof x.text === 'string';
};

/** Reads a project file; throws ProjectFileError when it is not one, is from a newer version or is damaged. */
export function projectFromText(text: string): { data: ProjectData; raw: Record<string, Uint8Array> } {
  let json: Record<string, unknown>;
  try { json = JSON.parse(text.replace(/^﻿/, '')) as Record<string, unknown>; } catch { throw new ProjectFileError('notProject'); }
  if (!json || json.format !== FORMAT) throw new ProjectFileError('notProject');
  if (typeof json.version !== 'number' || json.version > VERSION) throw new ProjectFileError('newer');
  const project = json.project as Partial<ProjectData> | undefined;
  if (!project || !Array.isArray(project.tracks)) throw new ProjectFileError('damaged');
  for (const t of project.tracks) {
    if (!t || typeof t.id !== 'string' || typeof t.lang !== 'string' || !Array.isArray(t.cues) || !t.cues.every(isCue)) throw new ProjectFileError('damaged');
  }
  const data = withDefaults(project);
  if (data.referenceId && !data.tracks.some((t) => t.id === data.referenceId)) data.referenceId = data.tracks[0]?.id ?? null;
  const raw: Record<string, Uint8Array> = {};
  const originals = (json.originals ?? {}) as Record<string, unknown>;
  for (const t of data.tracks) {
    const b = originals[t.id];
    if (typeof b === 'string') { try { raw[t.id] = fromBase64(b); } catch { /* the text of the track is there anyway */ } }
  }
  return { data, raw };
}

// ---------------------------------------------------------------- which file is open, and is it saved

/** A cheap fingerprint of the project: equal data, equal number. */
function fingerprint(data: ProjectData): string {
  const s = JSON.stringify(data);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

interface FileState {
  /** Where the project was saved or opened from; null — never saved. */
  place: DocumentPlace | null;
  /** Something changed since it was saved or opened. */
  dirty: boolean;
  busy: boolean;
}

const KEY = 'subconstructor.projectFile';
const remembered = (): { place: DocumentPlace | null; mark: string | null } => {
  try {
    const x = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { name: string; path?: string; mark: string } | null;
    return x ? { place: { name: x.name, path: x.path }, mark: x.mark } : { place: null, mark: null };
  } catch { return { place: null, mark: null }; }
};
const remember = (place: DocumentPlace | null, data: ProjectData | null) => {
  try {
    if (!place || !data) localStorage.removeItem(KEY);
    // The browser's file handle cannot be stored this way: after a reload "Save" asks once again.
    else localStorage.setItem(KEY, JSON.stringify({ name: place.name, path: place.path, mark: fingerprint(data) }));
  } catch { /* storage unavailable */ }
};

export const useProjectFile = create<FileState>(() => {
  const { place, mark } = remembered();
  const data = projectDataOf(useProject.getState());
  // After a restart: the project is as it was saved when the fingerprints match.
  const dirty = place ? mark !== fingerprint(data) : data.tracks.length > 0;
  return { place, dirty, busy: false };
});

/** Any change of what a project file holds marks it unsaved. */
let quiet = false;
useProject.subscribe((s, prev) => {
  if (quiet || useProjectFile.getState().dirty) return;
  const a = projectDataOf(s), b = projectDataOf(prev);
  if ((Object.keys(a) as Array<keyof ProjectData>).some((k) => a[k] !== b[k])) useProjectFile.setState({ dirty: true });
});

// ---------------------------------------------------------------- actions

const t = (key: MessageKey, params?: Record<string, string | number>) => translate(useI18n.getState().lang, key, params);

/** Saves the project to its file (asks where the first time, or always with `as`). True when it was saved. */
export async function saveProject(as = false): Promise<boolean> {
  const fs = useProjectFile.getState();
  if (fs.busy) return false;
  const st = useProject.getState();
  const data = projectDataOf(st);
  const name = fs.place?.name ?? `${st.baseName || 'project'}.${PROJECT_EXT}`;
  useProjectFile.setState({ busy: true });
  try {
    const bytes = new TextEncoder().encode(projectToText(data, st.raw));
    const result = await saveDocument({ name, bytes, mime: 'application/json' }, fs.place, as || !fs.place, FILTER);
    if (result.kind === 'cancelled') return false;
    // Changes made while the file was being written still count as unsaved.
    const changed = projectDataOf(useProject.getState());
    const same = (Object.keys(changed) as Array<keyof ProjectData>).every((k) => changed[k] === data[k]);
    useProjectFile.setState({ place: result.place, dirty: !same });
    remember(result.place, data);
    st.showToast(t(result.kind === 'saved' ? 'project.saved' : 'project.downloaded', { name: result.place.name }));
    return true;
  } catch (error) {
    st.notify(t('project.saveError', { error: error instanceof Error ? error.message : String(error) }));
    return false;
  } finally {
    useProjectFile.setState({ busy: false });
  }
}

/** Before the current project is replaced: unsaved changes are saved, thrown away, or the action is cancelled. */
async function mayReplace(): Promise<boolean> {
  const { dirty } = useProjectFile.getState();
  if (!dirty || !useProject.getState().tracks.length) return true;
  const answer = await ask({ title: t('project.askTitle'), text: t('project.askText'), ok: t('project.askSave'), alt: t('project.askDiscard'), cancel: t('action.cancel') });
  if (answer === 'cancel') return false;
  return answer === 'alt' || saveProject();
}

async function replace(data: ProjectData, raw: Record<string, Uint8Array>, place: DocumentPlace | null) {
  quiet = true;
  try {
    await useProject.getState().loadProject(data, raw);
  } finally {
    quiet = false;
  }
  useProjectFile.setState({ place, dirty: false });
  remember(place, place ? data : null);
}

/** Opens a project file (from the picker, or one dropped onto the window). */
export async function openProject(file?: File): Promise<void> {
  const st = useProject.getState();
  let picked: { bytes: Uint8Array; place: DocumentPlace } | null;
  try {
    picked = file ? { bytes: new Uint8Array(await file.arrayBuffer()), place: { name: file.name } } : await openDocument(FILTER);
  } catch (error) {
    st.notify(t('project.openError', { error: error instanceof Error ? error.message : String(error) }));
    return;
  }
  if (!picked) return;
  let parsed: ReturnType<typeof projectFromText>;
  try {
    parsed = projectFromText(new TextDecoder().decode(picked.bytes));
  } catch (error) {
    st.notify(error instanceof ProjectFileError ? t(`project.error.${error.problem}`, { name: picked.place.name }) : String(error));
    return;
  }
  if (!(await mayReplace())) return;
  await replace(parsed.data, parsed.raw, picked.place);
  useProject.getState().showToast(t('project.opened', { name: picked.place.name }));
}

/** An empty project (the current one is saved first if the user wants). */
export async function newProject(): Promise<void> {
  if (!(await mayReplace())) return;
  await replace({ ...EMPTY_PROJECT, qa: useProject.getState().qa }, {}, null);
  useProject.getState().showToast(t('project.started'));
}
