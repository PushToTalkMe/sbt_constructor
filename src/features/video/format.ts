import type { useT } from '@shared/i18n';

type T = ReturnType<typeof useT>;

/** "870 МБ", "8,7 ГБ". */
export function formatBytes(bytes: number, lang: string, t: T): string {
  const mb = bytes / 1024 / 1024;
  if (mb < 1000) return t('video.mb', { n: Math.max(0, Math.round(mb)).toLocaleString(lang) });
  return t('video.gb', { n: (mb / 1024).toLocaleString(lang, { maximumFractionDigits: mb < 10240 ? 1 : 0 }) });
}

/** "2 ч 03 мин", "45 мин", "40 с". */
export function formatDuration(seconds: number, t: T): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return t('video.sec', { s });
  const minutes = Math.round(s / 60), h = Math.floor(minutes / 60), m = minutes % 60;
  if (!h) return t('video.min', { m });
  return t('video.hourMin', { h, m: String(m).padStart(2, '0') });
}
