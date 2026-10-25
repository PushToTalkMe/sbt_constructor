/**
 * Project state: loaded tracks, the user's decisions (removed cues, anchors, resolved disputes, text and timing edits)
 * and the latest "Свести всё" result. Decisions are kept separately from the result, so every run starts
 * from the original files and simply re-applies them. Every decision can be undone (Ctrl+Z) and redone.
 */
import { create } from 'zustand';
import type { Resolution } from '@core/align/pair';
import { decodeBytes, guessLanguage, isRtlLanguage } from '@core/encoding';
import { parseSubtitles } from '@core/formats';
import type { MergedLook } from '@core/merge/export';
import type { Track } from '@core/model/types';
import { MAX_TRACKS, type RunInput, type RunOutput } from '@core/project';
import { baseText, splitParent, withTiming, type GridRow, type RowTime } from '@core/merge/grid';
import { DEFAULT_QA, fixAll, ISSUE_KINDS, type FixSet, type QaSettings } from '@core/quality/check';
import type { Anchor } from '@core/sync/sync';
import type { GlossaryEntry } from '@core/translate/glossary';
import { readFileBytes } from '@platform/files';
import { translate, useI18n, type MessageKey } from '@shared/i18n';
import { runInBackground } from './runner';

export type Tab = 'files' | 'align' | 'translate' | 'quality' | 'watch' | 'export';

export interface ExportFiles {
  merged: boolean;
  ass: boolean;
  separate: boolean;
  vtt: boolean;
}

/** Row key → times changed by hand or by a quality fix, and rows cut in two. */
export type RowTimes = Record<string, RowTime>;

/** Everything that survives a reload. */
export interface ProjectData {
  tracks: Track[];
  referenceId: string | null;
  removed: Record<string, number[]>;
  anchors: Record<string, Anchor[]>;
  resolutions: Record<string, Record<number, Resolution>>;
  /** `${trackId}|${rowKey}` → edited text */
  edits: Record<string, string>;
  /** Edit keys whose text came from a model and was not reviewed yet. */
  machine: Record<string, true>;
  /** Edit key → why the model changed the line (meaning check). */
  notes: Record<string, string>;
  /** Row key → times changed by hand or by a quality fix (shared by all tracks). */
  timing: RowTimes;
  /** Seconds every subtitle is moved by (checked on the user's video); the files stay as loaded. */
  timeShift: number;
  glossary: GlossaryEntry[];
  /** Notes about the film for the model: characters, their sex, who says "ты"/"вы" to whom, setting, terms. */
  filmNotes: string;
  qa: QaSettings;
  look: MergedLook;
  /** Track ids from top to bottom in merged output. */
  order: string[];
  exportEncoding: 'utf-8' | 'original';
  exportFiles: ExportFiles;
  /** Wrap right-to-left lines in direction marks on export. */
  rtlMarks: boolean;
  baseName: string;
}

/** The part of the project that undo/redo restores. */
type Snapshot = Pick<ProjectData, 'tracks' | 'referenceId' | 'removed' | 'anchors' | 'resolutions' | 'edits' | 'machine' | 'notes' | 'timing' | 'timeShift'>;

interface HistoryEntry {
  /** What the action was, for the undo/redo button titles. */
  label: MessageKey;
  state: Snapshot;
}

export interface TextChange {
  trackId: string;
  rowKey: string;
  text: string;
  /** Why a model changed it (shown on the ✨ mark). */
  note?: string;
}

/** What "Fix everything" should do. */
export interface FixEverything {
  credits: boolean;
  disputes: boolean;
  quality: boolean;
}

export interface FixReport {
  credits: number;
  disputes: number;
  fixes: number;
}

interface ProjectState extends ProjectData {
  /** Original bytes of each file, to decode again with another encoding (not persisted). */
  raw: Record<string, Uint8Array>;
  run: RunOutput | null;
  running: boolean;
  /** Files are being read and decoded. */
  loadingFiles: boolean;
  /** Inputs changed since the last run. */
  stale: boolean;
  notice: string | null;
  toast: string | null;
  tab: Tab;
  selectedKey: string | null;
  disputesOpen: boolean;
  past: HistoryEntry[];
  future: HistoryEntry[];

  addFiles(files: File[]): Promise<void>;
  removeTrack(id: string): void;
  setReference(id: string): void;
  setEncoding(id: string, encoding: string): void;
  setLang(id: string, lang: string): void;
  alignAll(): Promise<void>;
  removeCues(trackId: string, cueIds: number[]): Promise<void>;
  restoreCues(trackId: string): Promise<void>;
  anchor(trackId: string, cueId: number, refId: number): Promise<void>;
  resolve(items: Array<{ trackId: string; cueId: number; resolution: Resolution }>): Promise<void>;
  editText(trackId: string, rowKey: string, text: string | null): void;
  setTiming(rowKey: string, times: { start: number; end: number } | null): void;
  /** Model output: written as edits and marked for review (the caller records history once per job). */
  applyTranslations(changes: readonly TextChange[]): void;
  applyFixes(fixes: FixSet): void;
  /** Every automatic quality fix, repeated until nothing is left (halves of cut rows need a pass of their own). No history: part of the caller's step. Returns the number of fixes. */
  polishQuality(): number;
  /** A half of a row cut in two → the whole row again. */
  unsplit(rowKey: string): void;
  /**
   * Moves every subtitle of every language by `seconds` (they are early or late on the video). One undo step.
   * `applied` runs in the same moment the moved rows appear.
   */
  shiftAll(seconds: number, applied?: () => void): Promise<void>;
  /**
   * The recommended choice everywhere, as one undo step: remove translator ads, resolve disputed places as
   * suggested (both followed by a new alignment), then apply every automatic quality fix.
   */
  fixEverything(what: FixEverything): Promise<FixReport>;
  addTranslatedTrack(track: Track): Promise<void>;
  setGlossary(glossary: GlossaryEntry[]): void;
  setFilmNotes(notes: string): void;
  setQa(patch: Partial<QaSettings>): void;
  /** Saves the current state as one undo step. */
  remember(label: MessageKey): void;
  undo(): Promise<void>;
  redo(): Promise<void>;
  select(key: string | null): void;
  setTab(tab: Tab): void;
  openDisputes(open: boolean): void;
  setExport(patch: Partial<Pick<ProjectData, 'look' | 'order' | 'exportEncoding' | 'exportFiles' | 'baseName' | 'rtlMarks'>>): void;
  notify(message: string | null): void;
  dismissNotice(): void;
  /** Short message that disappears by itself ("Undone: text edit", "Saved to …"). */
  showToast(message: string): void;
}

const STORE_KEY = 'subconstructor.project.v1';
const HISTORY_LIMIT = 100;
const t = (key: MessageKey, params?: Record<string, string | number>) => translate(useI18n.getState().lang, key, params);
let idCounter = 0;
export const newId = (prefix = 't') => `${prefix}${Date.now().toString(36)}${(idCounter++).toString(36)}`;

const EMPTY: ProjectData = {
  tracks: [],
  referenceId: null,
  removed: {},
  anchors: {},
  resolutions: {},
  edits: {},
  machine: {},
  notes: {},
  timing: {},
  timeShift: 0,
  glossary: [],
  filmNotes: '',
  qa: DEFAULT_QA,
  look: 'stack',
  order: [],
  exportEncoding: 'utf-8',
  exportFiles: { merged: true, ass: false, separate: true, vtt: false },
  rtlMarks: true,
  baseName: '',
};

function loadSaved(): ProjectData {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<ProjectData> | null;
    return saved ? { ...EMPTY, ...saved, qa: { ...DEFAULT_QA, ...saved.qa } } : EMPTY;
  } catch {
    return EMPTY;
  }
}

/** File name without extension and a trailing language tag: "Movie.RUS.srt" → "Movie". */
function baseNameOf(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').replace(/[._ -](rus?|eng?|fa|per|fas|ara?|chi|zho?|spa?|fre|fra|ger|deu)$/i, '');
}

function trackFromBytes(id: string, fileName: string, bytes: Uint8Array, encoding?: string): Track | null {
  const decoded = decodeBytes(bytes, encoding);
  const { format, cues } = parseSubtitles(fileName, decoded.text);
  if (!cues.length) return null;
  const { lang, dir } = guessLanguage(cues.map((c) => c.text).join('\n'));
  return { id, fileName, format, lang, dir, encoding: decoded.encoding, encodingConfidence: decoded.confidence, cues };
}

const omitKey = <T,>(obj: Record<string, T>, key: string) => Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));
const omitTrackKeys = <T,>(obj: Record<string, T>, trackId: string) => Object.fromEntries(Object.entries(obj).filter(([k]) => !k.startsWith(`${trackId}|`)));

/** Merged-output order: known tracks in their order, new ones added above the reference (which stays last by default). */
function normalizeOrder(order: readonly string[], tracks: readonly Track[], referenceId: string | null): string[] {
  const ids = new Set(tracks.map((x) => x.id));
  const kept = order.filter((id) => ids.has(id));
  const missing = tracks.map((x) => x.id).filter((id) => !kept.includes(id) && id !== referenceId);
  const refMissing = referenceId && ids.has(referenceId) && !kept.includes(referenceId) ? [referenceId] : [];
  return [...kept, ...missing, ...refMissing];
}

const snap = (s: ProjectData): Snapshot => ({
  tracks: s.tracks, referenceId: s.referenceId, removed: s.removed, anchors: s.anchors,
  resolutions: s.resolutions, edits: s.edits, machine: s.machine, notes: s.notes, timing: s.timing, timeShift: s.timeShift,
});

/** Text of a track in a row with edits — the same rule as features/project/selectors (kept here to avoid an import cycle). */
const textOfState = (s: ProjectData) => (row: GridRow, id: string) => s.edits[`${id}|${row.key}`] ?? baseText(row, id, s.referenceId);

/**
 * The project with a set of quality fixes applied: text edits (an edit back to the original text is dropped),
 * new times, and rows cut in two (a ✨ mark of a cut line goes to both halves).
 */
function withFixes(s: ProjectData & { run: RunOutput | null }, fixes: FixSet): Pick<ProjectData, 'edits' | 'timing' | 'machine' | 'notes'> {
  const edits = { ...s.edits }, timing = { ...s.timing }, machine = { ...s.machine }, notes = { ...s.notes };
  const rows = new Map(withTiming(s.run?.grid ?? [], s.timing).map((r) => [r.key, r]));
  for (const f of fixes.texts) {
    const key = `${f.trackId}|${f.rowKey}`;
    const row = rows.get(f.rowKey);
    if (row && baseText(row, f.trackId, s.referenceId) === f.text) delete edits[key]; else edits[key] = f.text;
  }
  for (const f of fixes.timing) timing[f.rowKey] = { start: f.start, end: f.end };
  for (const f of fixes.splits) {
    const row = rows.get(f.rowKey);
    if (!row) continue;
    timing[f.rowKey] = { start: row.start, end: row.end, split: { at: f.at, parts: f.parts } };
    for (const [trackId, halves] of Object.entries(f.parts)) {
      const key = `${trackId}|${f.rowKey}`;
      if (!machine[key]) continue;
      halves.forEach((text, n) => {
        if (!text) return;
        const half = `${trackId}|${f.rowKey}~${n + 1}`;
        edits[half] = text;
        machine[half] = true;
        if (notes[key]) notes[half] = notes[key];
      });
    }
  }
  return { edits, timing, machine, notes };
}

const fixCount = (f: FixSet) => f.texts.length + f.timing.length + f.splits.length;

/** Did anything that "Свести всё" depends on change? Edits and timing are applied on top of the result. */
const alignmentChanged = (a: Snapshot, b: Snapshot) =>
  a.tracks !== b.tracks || a.referenceId !== b.referenceId || a.removed !== b.removed || a.anchors !== b.anchors || a.resolutions !== b.resolutions
  || a.timeShift !== b.timeShift;

/** Hand-made times and cut rows moved together with the subtitles. */
function shiftTiming(timing: RowTimes, seconds: number): RowTimes {
  const move = (x: number) => Math.max(0, Math.round((x + seconds) * 1000) / 1000);
  return Object.fromEntries(Object.entries(timing).map(([key, t]) => {
    const start = move(t.start);
    return [key, { start, end: Math.max(start + 0.1, move(t.end)), ...(t.split ? { split: { ...t.split, at: move(t.split.at) } } : {}) }];
  }));
}

export const useProject = create<ProjectState>((set, get) => {
  /** Runs the alignment again when it is possible, otherwise drops the old result. */
  const realign = async () => {
    const s = get();
    if (s.tracks.length >= 2 && s.referenceId) await s.alignAll();
    else set({ run: null, stale: false });
  };

  const restore = async (from: 'past' | 'future') => {
    const s = get();
    const stack = s[from];
    const entry = stack[stack.length - 1];
    if (!entry) return;
    const current: HistoryEntry = { label: entry.label, state: snap(s) };
    const other = from === 'past' ? 'future' : 'past';
    set({
      ...entry.state,
      order: normalizeOrder(s.order, entry.state.tracks, entry.state.referenceId),
      [from]: stack.slice(0, -1),
      [other]: [...s[other], current],
    });
    get().showToast(t(from === 'past' ? 'history.undone' : 'history.redone', { action: t(entry.label) }));
    if (alignmentChanged(current.state, entry.state)) await realign();
  };

  return {
    ...loadSaved(),
    raw: {},
    run: null,
    running: false,
    loadingFiles: false,
    stale: false,
    notice: null,
    toast: null,
    tab: 'files',
    selectedKey: null,
    disputesOpen: false,
    past: [],
    future: [],

    remember(label) {
      set((s) => ({ past: [...s.past.slice(-(HISTORY_LIMIT - 1)), { label, state: snap(s) }], future: [] }));
    },

    undo: () => restore('past'),
    redo: () => restore('future'),

    async addFiles(files) {
      const added: Track[] = [];
      const raw: Record<string, Uint8Array> = {};
      const errors: string[] = [];
      set({ loadingFiles: true });
      try {
        for (const file of files) {
          if (get().tracks.length + added.length >= MAX_TRACKS) { errors.push(t('files.tooMany', { max: MAX_TRACKS })); break; }
          const id = newId();
          const bytes = await readFileBytes(file);
          // Let the loading bar paint between files: decoding a big file takes a moment.
          await new Promise((r) => setTimeout(r, 0));
          const track = trackFromBytes(id, file.name, bytes);
          if (!track) { errors.push(t('files.readError', { name: file.name })); continue; }
          added.push(track);
          raw[id] = bytes;
        }
      } finally {
        set({ loadingFiles: false });
      }
      if (!added.length) { set({ notice: errors[0] ?? null }); return; }
      get().remember('history.addFiles');
      set((s) => {
        const tracks = [...s.tracks, ...added];
        const referenceId = s.referenceId ?? added[0].id;
        const reference = tracks.find((x) => x.id === referenceId)!;
        return {
          tracks,
          referenceId,
          order: normalizeOrder(s.order, tracks, referenceId),
          raw: { ...s.raw, ...raw },
          baseName: s.baseName || baseNameOf(reference.fileName),
          stale: true,
          notice: errors[0] ?? null,
        };
      });
    },

    removeTrack(id) {
      get().remember('history.removeTrack');
      set((s) => {
        const tracks = s.tracks.filter((x) => x.id !== id);
        const referenceId = s.referenceId === id ? tracks[0]?.id ?? null : s.referenceId;
        // Raw bytes stay: undo may bring the track back.
        return {
          tracks,
          referenceId,
          order: s.order.filter((x) => x !== id),
          removed: omitKey(s.removed, id),
          anchors: omitKey(s.anchors, id),
          resolutions: omitKey(s.resolutions, id),
          edits: omitTrackKeys(s.edits, id),
          machine: omitTrackKeys(s.machine, id),
          notes: omitTrackKeys(s.notes, id),
          run: null,
          stale: true,
        };
      });
    },

    setReference(id) {
      get().remember('history.reference');
      // Anchors and resolutions refer to reference cue ids, so they no longer apply.
      set((s) => ({
        referenceId: id,
        order: [...s.order.filter((x) => x !== id), id],
        anchors: {},
        resolutions: {},
        run: null,
        stale: true,
      }));
    },

    setEncoding(id, encoding) {
      const s = get();
      const track = s.tracks.find((x) => x.id === id);
      const bytes = s.raw[id];
      if (!track || !bytes) return;
      const next = trackFromBytes(id, track.fileName, bytes, encoding);
      if (!next) return;
      s.remember('history.encoding');
      set({ tracks: s.tracks.map((x) => (x.id === id ? { ...next, lang: track.lang, dir: track.dir } : x)), stale: true });
    },

    setLang(id, lang) {
      get().remember('history.lang');
      set((s) => ({ tracks: s.tracks.map((x) => (x.id === id ? { ...x, lang, dir: isRtlLanguage(lang) ? 'rtl' : 'ltr' } : x)) }));
    },

    async alignAll() {
      const s = get();
      const reference = s.tracks.find((x) => x.id === s.referenceId);
      const targets = s.tracks.filter((x) => x.id !== s.referenceId);
      if (!reference || !targets.length) { set({ notice: t('files.needTwo') }); return; }
      const input: RunInput = { reference, targets, removed: s.removed, anchors: s.anchors, resolutions: s.resolutions, shift: s.timeShift };
      set({ running: true });
      try {
        const run = await runInBackground(input);
        // "Two tracks needed" no longer applies once they have been aligned.
        set((cur) => ({ run, running: false, stale: false, tab: cur.tab === 'files' ? 'align' : cur.tab, notice: cur.notice === t('files.needTwo') ? null : cur.notice }));
      } catch (error) {
        set({ running: false, notice: error instanceof Error ? error.message : String(error) });
      }
    },

    async removeCues(trackId, cueIds) {
      get().remember('history.removeCues');
      set((s) => ({ removed: { ...s.removed, [trackId]: [...new Set([...(s.removed[trackId] ?? []), ...cueIds])] } }));
      await get().alignAll();
    },

    async restoreCues(trackId) {
      get().remember('history.restoreCues');
      set((s) => ({ removed: omitKey(s.removed, trackId) }));
      await get().alignAll();
    },

    async anchor(trackId, cueId, refId) {
      get().remember('history.anchor');
      set((s) => ({
        anchors: { ...s.anchors, [trackId]: [...(s.anchors[trackId] ?? []).filter((a) => a.targetId !== cueId), { targetId: cueId, refId }] },
        resolutions: { ...s.resolutions, [trackId]: { ...(s.resolutions[trackId] ?? {}), [cueId]: { kind: 'whole', refId } } },
      }));
      await get().alignAll();
    },

    async resolve(items) {
      get().remember('history.resolve');
      set((s) => {
        const resolutions = { ...s.resolutions };
        for (const { trackId, cueId, resolution } of items) resolutions[trackId] = { ...(resolutions[trackId] ?? {}), [cueId]: resolution };
        return { resolutions };
      });
      await get().alignAll();
    },

    editText(trackId, rowKey, text) {
      const key = `${trackId}|${rowKey}`;
      const s = get();
      if (text === null ? !(key in s.edits) && !s.machine[key] : s.edits[key] === text && !s.machine[key]) return;
      s.remember('history.edit');
      // A person looked at the text, so it is no longer an unchecked machine translation.
      set((cur) => ({
        edits: text === null ? omitKey(cur.edits, key) : { ...cur.edits, [key]: text },
        machine: omitKey(cur.machine, key),
        notes: omitKey(cur.notes, key),
      }));
    },

    setTiming(rowKey, times) {
      get().remember('history.timing');
      set((s) => ({ timing: times ? { ...s.timing, [rowKey]: times } : omitKey(s.timing, rowKey) }));
    },

    applyTranslations(changes) {
      if (!changes.length) return;
      set((s) => {
        const edits = { ...s.edits }, machine = { ...s.machine }, notes = { ...s.notes };
        for (const c of changes) {
          const key = `${c.trackId}|${c.rowKey}`;
          edits[key] = c.text;
          machine[key] = true;
          if (c.note) notes[key] = c.note; else delete notes[key];
        }
        return { edits, machine, notes };
      });
    },

    async fixEverything(what) {
      const report: FixReport = { credits: 0, disputes: 0, fixes: 0 };
      const s0 = get();
      if (!s0.run) return report;
      s0.remember('history.fixAll');
      // 1. Ads out and disputes resolved as suggested: both change the alignment.
      const removed = { ...s0.removed }, resolutions = { ...s0.resolutions };
      for (const tr of s0.run.tracks) {
        if (what.credits) {
          const ids = tr.causes.flatMap((c) => (c.kind === 'credits' ? c.cueIds : []));
          if (ids.length) { removed[tr.trackId] = [...new Set([...(removed[tr.trackId] ?? []), ...ids])]; report.credits += ids.length; }
        }
        if (what.disputes && tr.alignment.disputes.length) {
          resolutions[tr.trackId] = { ...(resolutions[tr.trackId] ?? {}) };
          for (const d of tr.alignment.disputes) resolutions[tr.trackId][d.cueId] = d.suggestion;
          report.disputes += tr.alignment.disputes.length;
        }
      }
      if (report.credits || report.disputes) {
        set({ removed, resolutions });
        await get().alignAll();
      }
      // 2. Every automatic quality fix on the new rows (part of the same undo step).
      if (what.quality) report.fixes = get().polishQuality();
      return report;
    },

    polishQuality() {
      let total = 0;
      // Cut rows get their own pass (their halves may need new times or another cut); a few passes are always enough.
      for (let pass = 0; pass < 6; pass++) {
        const s = get();
        if (!s.run) break;
        const input = { rows: withTiming(s.run.grid, s.timing), tracks: s.tracks, textOf: textOfState(s), settings: s.qa, glossary: s.glossary };
        const fixes = fixAll(input, new Set(ISSUE_KINDS));
        if (!fixCount(fixes)) break;
        total += pass === 0 ? fixCount(fixes) : fixes.splits.length;
        set(withFixes(s, fixes));
      }
      return total;
    },

    applyFixes(fixes) {
      if (!fixCount(fixes)) return;
      get().remember('history.fix');
      set((s) => withFixes(s, fixes));
    },

    unsplit(rowKey) {
      const parent = splitParent(rowKey);
      if (!parent) return;
      get().remember('history.unsplit');
      set((s) => {
        const timing = { ...s.timing };
        const entry = timing[parent];
        if (entry) {
          const { start, end } = entry;
          const grid = s.run?.grid.find((r) => r.key === parent);
          // Times the cut kept from the row itself are no hand-made change.
          const same = !grid || (Math.abs(grid.start - start) < 0.0005 && Math.abs(grid.end - end) < 0.0005);
          if (same || splitParent(parent)) delete timing[parent]; else timing[parent] = { start, end };
        }
        const inside = (rowKey: string) => rowKey.startsWith(`${parent}~`);
        const drop = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([k]) => !inside(k.slice(k.indexOf('|') + 1))));
        for (const k of Object.keys(timing)) if (inside(k)) delete timing[k];
        return { timing, edits: drop(s.edits), machine: drop(s.machine), notes: drop(s.notes), selectedKey: parent };
      });
    },

    async shiftAll(seconds, applied) {
      const step = Math.round(seconds * 1000) / 1000;
      const s = get();
      const reference = s.tracks.find((x) => x.id === s.referenceId);
      if (!step || !reference || !s.run) return;
      const timeShift = Math.round((s.timeShift + step) * 1000) / 1000;
      s.remember('history.shift');
      set({ running: true });
      try {
        // All languages share the grid, so they move together. The new result, the moved hand-made times and cut rows
        // arrive in one update — no moment where half of the rows have moved.
        const run = await runInBackground({
          reference, targets: s.tracks.filter((x) => x.id !== s.referenceId), removed: s.removed, anchors: s.anchors, resolutions: s.resolutions, shift: timeShift,
        });
        set((cur) => ({ run, running: false, stale: false, timeShift, timing: shiftTiming(cur.timing, step) }));
        applied?.();
      } catch (error) {
        set({ running: false, notice: error instanceof Error ? error.message : String(error) });
      }
    },

    async addTranslatedTrack(track) {
      if (get().tracks.length >= MAX_TRACKS) { set({ notice: t('files.tooMany', { max: MAX_TRACKS }) }); return; }
      get().remember('history.translateTrack');
      set((s) => {
        const tracks = [...s.tracks, track];
        const referenceId = s.referenceId ?? track.id;
        return { tracks, referenceId, order: normalizeOrder(s.order, tracks, referenceId), stale: true };
      });
      await realign();
    },

    setGlossary: (glossary) => set({ glossary }),
    setFilmNotes: (filmNotes) => set({ filmNotes }),
    setQa: (patch) => set((s) => ({ qa: { ...s.qa, ...patch } })),
    select: (key) => set({ selectedKey: key }),
    setTab: (tab) => set({ tab }),
    openDisputes: (open) => set({ disputesOpen: open }),
    setExport: (patch) => set(patch),
    notify: (message) => set({ notice: message }),
    dismissNotice: () => set({ notice: null }),
    showToast(message) {
      clearTimeout(toastTimer);
      set({ toast: message });
      toastTimer = setTimeout(() => set({ toast: null }), 2600);
    },
  };
});

let toastTimer: ReturnType<typeof setTimeout> | undefined;

// Autosave the project (debounced). Large projects that do not fit are simply not saved.
let saveTimer: ReturnType<typeof setTimeout> | undefined;
useProject.subscribe((s) => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const data: ProjectData = {
      tracks: s.tracks, referenceId: s.referenceId, removed: s.removed, anchors: s.anchors, resolutions: s.resolutions,
      edits: s.edits, machine: s.machine, notes: s.notes, timing: s.timing, timeShift: s.timeShift, glossary: s.glossary, filmNotes: s.filmNotes, qa: s.qa,
      look: s.look, order: s.order, exportEncoding: s.exportEncoding, exportFiles: s.exportFiles, rtlMarks: s.rtlMarks, baseName: s.baseName,
    };
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch { /* quota exceeded or storage disabled */ }
  }, 600);
});
