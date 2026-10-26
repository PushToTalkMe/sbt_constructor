/**
 * FFmpeg on this device: found or not, installing it from inside the app, removing the app's own copy.
 * Only the Windows app runs programs; in a browser and on a phone this stays "unavailable".
 */
import { create } from 'zustand';
import {
  cancelInstall, getTools, installTools, removeTools, videoToolsAvailable,
  type InstallProgress, type ToolsStatus,
} from '@platform/videoTools';

interface VideoToolsState {
  status: ToolsStatus | null;
  checking: boolean;
  installing: boolean;
  progress: InstallProgress | null;
  /** Error code or text of the last install. */
  error: string | null;
}

export const useVideoTools = create<VideoToolsState>(() => ({ status: null, checking: false, installing: false, progress: null, error: null }));

let checking: Promise<ToolsStatus | null> | null = null;

/** What this device has (checked once; `refresh` checks again). */
export function checkVideoTools(refresh = false): Promise<ToolsStatus | null> {
  if (!videoToolsAvailable) return Promise.resolve(null);
  const known = useVideoTools.getState().status;
  if (known && !refresh) return Promise.resolve(known);
  if (checking) return checking;
  useVideoTools.setState({ checking: true });
  checking = getTools(refresh)
    .then((status) => { useVideoTools.setState({ status }); return status; })
    .catch(() => null)
    .finally(() => { checking = null; useVideoTools.setState({ checking: false }); });
  return checking;
}

export async function installVideoTools(): Promise<boolean> {
  useVideoTools.setState({ installing: true, progress: null, error: null });
  try {
    const status = await installTools((progress) => useVideoTools.setState({ progress }));
    useVideoTools.setState({ status, installing: false, progress: null });
    return true;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    useVideoTools.setState({ installing: false, progress: null, error: error === 'cancelled' ? null : error });
    return false;
  }
}

export const cancelVideoToolsInstall = () => void cancelInstall();

export async function removeVideoTools(): Promise<void> {
  try {
    useVideoTools.setState({ status: await removeTools() });
  } catch (e) {
    useVideoTools.setState({ error: e instanceof Error ? e.message : String(e) });
  }
}

/** FFmpeg that can do what is asked: draw subtitles (libass) or just read sound. */
export const toolsReady = (s: ToolsStatus | null, need: 'burn' | 'audio') => !!s?.found && (need === 'audio' || s.subtitles);
