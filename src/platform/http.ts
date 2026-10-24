/**
 * HTTP for talking to model servers. In the Windows and Android apps requests go through Rust
 * (tauri-plugin-http), so the server does not have to allow the page's origin (CORS).
 * In a browser it is the ordinary fetch.
 */
import { isTauri } from './files';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

let native: Promise<Fetch> | null = null;

export function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  if (!isTauri) return fetch(url, init);
  native ??= import('@tauri-apps/plugin-http').then((m) => m.fetch as Fetch);
  return native.then((f) => f(url, init));
}

/** Readable error for a failed response: status plus the start of the body. */
export async function responseError(res: Response): Promise<string> {
  let body = '';
  try { body = (await res.text()).slice(0, 300); } catch { /* no body */ }
  return `HTTP ${res.status}${body ? ` — ${body}` : ''}`;
}
