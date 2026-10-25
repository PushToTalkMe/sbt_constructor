/** Quality issues as they are marked in the alignment table: errors and warnings per cell and per row. */
import { SEVERITY, type Issue } from '@core/quality/check';
import type { Translate } from '@shared/i18n';

export interface RowQa {
  /** Track id → issues of that cell. */
  cells: Record<string, Issue[]>;
  /** Issues of the row's timing (shared by all tracks). */
  row: Issue[];
  /** The worst severity in the row. */
  worst: 'error' | 'warn';
}

/** Errors and warnings by row key (notes — missing translations, glossary hints — stay on the quality screen). */
export function qaByRow(issues: readonly Issue[]): Map<string, RowQa> {
  const out = new Map<string, RowQa>();
  for (const issue of issues) {
    const sev = SEVERITY[issue.kind];
    if (sev === 'info') continue;
    let m = out.get(issue.rowKey);
    if (!m) { m = { cells: {}, row: [], worst: 'warn' }; out.set(issue.rowKey, m); }
    if (issue.trackId) (m.cells[issue.trackId] ??= []).push(issue); else m.row.push(issue);
    if (sev === 'error') m.worst = 'error';
  }
  return out;
}

/** One line per issue for a tooltip: "Long line — 48 chars, limit 42". */
export function describeIssues(issues: readonly Issue[], t: Translate): string {
  return issues.map((i) => {
    const msg = i.info && Object.keys(i.info).length ? t(`quality.msg.${i.kind}`, i.info) : '';
    return `• ${t(`quality.kind.${i.kind}`)}${msg ? ` — ${msg}` : ''}`;
  }).join('\n');
}
