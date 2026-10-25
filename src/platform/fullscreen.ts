/**
 * Full screen for the video player. In the browser the player element goes full screen; in the desktop app the
 * element only fills the window, so the window goes full screen too.
 */
import { isTauri } from './files';

async function windowFullscreen(on: boolean): Promise<void> {
  if (!isTauri) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setFullscreen(on);
  } catch {
    // Android and older systems: the element still fills the view.
  }
}

export async function enterFullscreen(el: HTMLElement): Promise<void> {
  await el.requestFullscreen?.().catch(() => undefined);
  await windowFullscreen(true);
}

export async function exitFullscreen(): Promise<void> {
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
  await windowFullscreen(false);
}
