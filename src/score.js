// Pure scoring and selection of conclusions — no DOM here.
// Conclusions follow docs/выводы.odt; their texts are the s.* (surgical) / p.* (plastic) keys in data/doc-ru.js:
// <key>.range, <key>.name, <key>.1…<key>.<lines> (recommendation lines), optional <key>.note and <key>.bmi(.1).
import { SECTIONS } from './data/caprini.js';

// `level` 1–6 picks the colour: very low → extremely high.
export const SURGICAL_GROUPS = [
  { key: 's.low', min: 0, max: 2, level: 2, lines: 1 },
  { key: 's.moderate', min: 3, max: 4, level: 3, lines: 3 },
  { key: 's.high', min: 5, max: 8, level: 4, lines: 4 },
  { key: 's.veryhigh', min: 9, max: 10, level: 5, lines: 4 },
  { key: 's.extreme', min: 11, max: Infinity, level: 6, lines: 6, bmi: true },
];

export const PLASTIC_GROUPS = [
  { key: 'p.g1', min: 0, max: 2, level: 1, lines: 1 },
  { key: 'p.g2', min: 3, max: 4, level: 2, lines: 1 },
  { key: 'p.g3', min: 5, max: 6, level: 3, lines: 3, note: true },
  { key: 'p.g4', min: 7, max: 8, level: 4, lines: 4 },
  { key: 'p.g5', min: 9, max: 10, level: 5, lines: 4 },
  { key: 'p.g6', min: 11, max: Infinity, level: 6, lines: 6, bmi: true },
];

const visible = (node, values) => !node.showIf || node.showIf(values);

export const profileOf = (values) => (values.profile === 'plastic' ? 'plastic' : 'surgical');

/**
 * @returns {{ total: number, items: Array<{ id, pts, section, option?, n? }>, warnings: string[],
 *            profile: 'surgical' | 'plastic', group: object, notes: string[] }}
 */
export function calcScore(values) {
  const items = [];
  for (const section of SECTIONS) {
    if (!visible(section, values)) continue;
    for (const f of section.fields) {
      if (f.score === false || !visible(f, values)) continue;
      const val = values[f.id];
      if (f.options) {
        const opt = f.options.find((o) => o.v === val);
        if (!opt?.pts) continue;
        for (const part of opt.parts || [opt]) {
          items.push(part.field ? { id: part.field, pts: part.pts, section: section.id } : { id: f.id, option: part.v, pts: part.pts, section: section.id });
        }
      } else if (f.type === 'count') {
        const n = Math.min(Number(val) || 0, f.max);
        if (n > 0) items.push({ id: f.id, n, pts: f.pts * n, section: section.id });
      } else if (val) {
        items.push({ id: f.id, pts: f.pts, section: section.id });
      }
    }
  }
  const total = items.reduce((s, i) => s + i.pts, 0);

  const profile = profileOf(values);
  const group = (profile === 'plastic' ? PLASTIC_GROUPS : SURGICAL_GROUPS).find((g) => total >= g.min && total <= g.max);

  const warnings = [];
  if (!values.age) warnings.push('warn.age');
  if (!values.sex) warnings.push('warn.sex');

  items.sort((a, b) => b.pts - a.pts);
  return { total, items, warnings, profile, group, notes: ['c.bleeding'] };
}
