/**
 * Models of the built-in offline translator: Mozilla's Firefox Translations models (one per direction, all via
 * English), listed in Mozilla's public catalog. Here: which languages we offer, which model version to take,
 * and which models a pair of languages needs.
 */

/** Languages of the built-in translator (models exist both to and from English for each). */
export const OFFLINE_LANGS = ['en', 'ru', 'fa', 'de', 'fr', 'es', 'it', 'pt', 'tr', 'ar', 'uk', 'zh-Hans', 'ja', 'ko'] as const;

export type ModelFileType = 'model' | 'lex' | 'vocab' | 'srcvocab' | 'trgvocab';

export interface ModelFile {
  type: ModelFileType;
  name: string;
  /** sha256 of the file — also its key in local storage. */
  hash: string;
  size: number;
  /** Path on Mozilla's attachment CDN. */
  location: string;
}

export interface DirectionModel {
  from: string;
  to: string;
  version: string;
  files: ModelFile[];
}

/** "fa>en" → model of that direction. */
export type OfflineCatalog = Record<string, DirectionModel>;

/** A record of Mozilla's catalog (only the fields we use). */
export interface CatalogRecord {
  fromLang: string;
  toLang: string;
  fileType: string;
  name: string;
  version: string;
  filter_expression?: string;
  attachment: { hash: string; size: number; location: string };
}

export const directionKey = (from: string, to: string) => `${from}>${to}`;

/** Records meant for release builds of desktop Firefox (no filter, or "everything except Android release"). */
const RELEASE = new Set(['', "env.appinfo.OS != 'Android' || env.channel != 'release'"]);

const versionParts = (v: string) => v.split(/[^0-9]+/).filter(Boolean).map(Number);
function newer(a: string, b: string): boolean {
  const x = versionParts(a), y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

const TYPES = new Set<string>(['model', 'lex', 'vocab', 'srcvocab', 'trgvocab']);

/** For each direction to and from English of our languages: the newest complete release model. */
export function pickModels(records: readonly CatalogRecord[], langs: readonly string[] = OFFLINE_LANGS): OfflineCatalog {
  const out: OfflineCatalog = {};
  for (const lang of langs) {
    if (lang === 'en') continue;
    for (const [from, to] of [[lang, 'en'], ['en', lang]]) {
      const recs = records.filter((r) => r.fromLang === from && r.toLang === to && RELEASE.has(r.filter_expression ?? '') && TYPES.has(r.fileType));
      const versions = [...new Set(recs.map((r) => r.version))].sort((a, b) => (newer(a, b) ? -1 : newer(b, a) ? 1 : 0));
      for (const version of versions) {
        const files = recs.filter((r) => r.version === version).map((r): ModelFile => ({
          type: r.fileType as ModelFileType, name: r.name, hash: r.attachment.hash, size: r.attachment.size, location: r.attachment.location,
        }));
        const has = (t: ModelFileType) => files.some((f) => f.type === t);
        // Complete: a model, a shortlist and either one shared vocabulary or separate source/target ones.
        if (has('model') && has('lex') && (has('vocab') || (has('srcvocab') && has('trgvocab')))) {
          out[directionKey(from, to)] = { from, to, version, files };
          break;
        }
      }
    }
  }
  return out;
}

/** Our language code → the code of the offline translator ("zh-Hans" stays, other variants drop the region). */
export function offlineLang(lang: string): string | null {
  if (lang === 'zh' || lang === 'zh-Hans' || lang === 'zh-CN') return 'zh-Hans';
  const base = lang.split('-')[0];
  return (OFFLINE_LANGS as readonly string[]).includes(base) ? base : null;
}

/** Directions needed to translate `from` → `to`: one, or two through English. Null when a language is not offered. */
export function offlineRoute(from: string, to: string): Array<[string, string]> | null {
  const a = offlineLang(from), b = offlineLang(to);
  if (!a || !b) return null;
  if (a === b) return [];
  if (a === 'en' || b === 'en') return [[a, b]];
  return [[a, 'en'], ['en', b]];
}
